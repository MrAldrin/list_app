import { BlockList, isIP } from 'node:net';

// Addresses that are not on the public internet (IANA special-purpose registries).
// The server must never fetch them for a link: they reach its own private network.
const blocked = new BlockList();
const RANGES: readonly [string, number][] = [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 3],
	// Inside the public IPv6 range, but tunnels, tests or documentation.
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['3fff::', 20]
];
for (const [address, prefix] of RANGES)
	blocked.addSubnet(address, prefix, address.includes(':') ? 'ipv6' : 'ipv4');
// Public IPv6 is only 2000::/3. Everything else (loopback, private, mapped IPv4) is refused.
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
	const version = isIP(address);
	if (version === 4) return !blocked.check(address, 'ipv4');
	if (version === 6) return publicV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
	return false;
}
