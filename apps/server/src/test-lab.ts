import { BlockList, isIP } from "node:net"

/**
 * Where Google's test devices connect from. Google Play tries every release of the Android app on them, and signs in
 * with an account made for that. From https://firebase.google.com/docs/test-lab/android/get-started, which changes
 * about once a year. Blocks inside another one are left out.
 */
const BLOCKS = [
  "70.32.128.0/19",
  "108.177.6.0/23",
  "108.177.18.192/26",
  "108.177.24.160/27",
  "108.177.25.128/27",
  "108.177.26.128/26",
  "108.177.29.0/27",
  "108.177.29.64/27",
  "108.177.29.192/26",
  "108.177.31.160/27",
  "172.217.120.64/26",
  "172.217.120.128/26",
  "199.36.156.8/29",
  "199.36.156.16/28",
  "209.85.131.0/27",
  "2001:4860:1008::/48",
  "2001:4860:1018::/48",
  "2001:4860:1019::/48",
  "2001:4860:101d::/48",
  "2001:4860:101e::/48",
  "2001:4860:1020::/48",
  "2001:4860:1022::/48",
  "2001:4860:1031::/48",
  "2001:4860:1037::/48",
  "2001:4860:1038::/48",
  "2001:4860:103a::/48",
  "34.68.194.64/29",
  "34.69.234.64/29",
  "34.73.34.72/29",
  "34.73.178.72/29",
  "34.74.10.72/29",
  "34.136.2.136/29",
  "34.136.50.136/29",
  "34.145.234.144/29",
  "35.192.160.56/29",
  "35.196.166.80/29",
  "35.196.169.240/29",
  "35.203.128.0/28",
  "35.234.176.160/28",
  "35.243.2.0/27",
  "35.245.243.240/29",
  "199.192.115.0/30",
  "199.192.115.8/30",
  "199.192.115.16/29",
]

const testLab = new BlockList()
for (const block of BLOCKS) {
  const [address, bits] = block.split("/") as [string, string]
  testLab.addSubnet(address, Number(bits), isIP(address) === 6 ? "ipv6" : "ipv4")
}

export function isTestLab(address: string | null): boolean {
  const version = isIP(address ?? "")
  return version !== 0 && testLab.check(address!, version === 6 ? "ipv6" : "ipv4")
}
