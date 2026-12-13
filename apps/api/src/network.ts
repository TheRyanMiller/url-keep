import ipaddr from "ipaddr.js";

export function publicAddress(ip: string) {
  if (!ipaddr.isValid(ip)) return false;
  const address = ipaddr.parse(ip);
  return (
    address.range() === "unicast" &&
    (address.kind() === "ipv4" ||
      (address as ipaddr.IPv6).match(ipaddr.parse("2000::") as ipaddr.IPv6, 3))
  );
}
export function publicHost(host: string) {
  const name = host.toLowerCase().replace(/^\[|\]$|\.$/g, "");
  return ipaddr.isValid(name)
    ? publicAddress(name)
    : name.includes(".") && !/\.(local|localhost|internal|home|lan|arpa)$/.test(name);
}
