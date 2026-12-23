// Whether a resolved address may be connected to for a client metadata document (#421, design
// sections 5.6 and 6, "CIMD SSRF"). A vendor's DNS name can in principle resolve anywhere, so the
// address the resolver gave back must be globally reachable before the fetch connects to it, and the
// fetch connects to that address and no other (cimd.ts pins it).
//
// The input is what a resolver returns: an IPv4 address in dotted decimal, or an IPv6 address. Only the
// canonical forms parse: an IPv4 address in decimal, octal or hex, a short form (127.1), a leading zero,
// an IPv6 zone id (%eth0) or brackets is not an address here, and what does not parse is refused.
// IPv4 is refused in every range the IANA special-purpose registry does not mark globally reachable;
// IPv6 is accepted only in global unicast (2000::/3) outside its special blocks, so loopback,
// unspecified, IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), NAT64 (64:ff9b::/96 and
// 64:ff9b:1::/48), discard, unique-local, link-local, site-local and multicast never pass, nor do 6to4
// and Teredo, which carry an IPv4 address of the sender's choosing.

const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const IPV4 = new RegExp(`^${OCTET}(\\.${OCTET}){3}$`)

function v4(raw: string): number | null {
    if (!IPV4.test(raw)) return null
    return raw.split('.').reduce((n, o) => n * 256 + Number(o), 0)
}

// [first address, prefix length] of the IPv4 ranges that are not globally reachable.
const V4_BLOCKED: [string, number][] = [
    ['0.0.0.0', 8], // this network, unspecified
    ['10.0.0.0', 8], // private
    ['100.64.0.0', 10], // shared address space (CGNAT), Tailscale's addresses included
    ['127.0.0.0', 8], // loopback
    ['169.254.0.0', 16], // link-local, cloud metadata included
    ['172.16.0.0', 12], // private
    ['192.0.0.0', 24], // IETF protocol assignments
    ['192.0.2.0', 24], // documentation
    ['192.88.99.0', 24], // 6to4 relay anycast (deprecated)
    ['192.168.0.0', 16], // private
    ['198.18.0.0', 15], // benchmarking
    ['198.51.100.0', 24], // documentation
    ['203.0.113.0', 24], // documentation
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4], // reserved, broadcast included
]

function inV4(n: number, [base, len]: [string, number]): boolean {
    const size = 2 ** (32 - len)
    return Math.floor(n / size) === Math.floor((v4(base) as number) / size)
}

// An IPv6 address as 8 groups of 16 bits, or null. An IPv4 tail (::ffff:1.2.3.4) counts as two groups,
// and only at the very end of the address.
function v6(raw: string): number[] | null {
    if (!/^[0-9a-fA-F:.]+$/.test(raw) || raw.split('::').length > 2) return null
    const groups = (part: string, last: boolean): number[] | null => {
        if (part === '') return []
        const out: number[] = []
        const pieces = part.split(':')
        for (let i = 0; i < pieces.length; i++) {
            const p = pieces[i]
            if (last && i === pieces.length - 1 && p.includes('.')) {
                const n = v4(p)
                if (n === null) return null
                out.push(Math.floor(n / 65536), n % 65536)
            } else if (/^[0-9a-fA-F]{1,4}$/.test(p)) {
                out.push(parseInt(p, 16))
            } else {
                return null
            }
        }
        return out
    }
    const [head, tail] = raw.split('::')
    if (tail === undefined) {
        const all = groups(head, true)
        return all && all.length === 8 ? all : null
    }
    const a = groups(head, false)
    const b = groups(tail, true)
    if (!a || !b || a.length + b.length > 7) return null
    return [...a, ...Array(8 - a.length - b.length).fill(0), ...b]
}

// Inside global unicast 2000::/3, the blocks that are not globally reachable or that embed an IPv4
// address: [first group values, prefix length].
const V6_BLOCKED: [number[], number][] = [
    [[0x2001, 0x0000], 23], // IETF protocol assignments, Teredo (2001::/32) included
    [[0x2001, 0x0db8], 32], // documentation
    [[0x2002], 16], // 6to4
    [[0x3fff, 0x0000], 20], // documentation
]

function inV6(g: number[], [base, len]: [number[], number]): boolean {
    for (let i = 0; i * 16 < len; i++) {
        const bits = Math.min(16, len - i * 16)
        const mask = (0xffff << (16 - bits)) & 0xffff
        if ((g[i] & mask) !== ((base[i] ?? 0) & mask)) return false
    }
    return true
}

export function isPublicAddress(raw: unknown): boolean {
    if (typeof raw !== 'string') return false
    const n = v4(raw)
    if (n !== null) return !V4_BLOCKED.some((r) => inV4(n, r))
    const g = v6(raw)
    if (!g) return false
    if ((g[0] & 0xe000) !== 0x2000) return false // outside 2000::/3
    return !V6_BLOCKED.some((r) => inV6(g, r))
}
