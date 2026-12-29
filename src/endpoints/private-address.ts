import { BlockList, isIP, isIPv6 } from 'node:net';

/** Endereços que não ficam na internet pública, e que só a nossa rede alcança. */
const privateAddresses = new BlockList();

for (const [address, prefix] of [
  ['0.0.0.0', 8], // esta rede
  ['10.0.0.0', 8], // rede privada
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // esta máquina
  ['169.254.0.0', 16], // link-local, onde ficam os metadados da AWS
  ['172.16.0.0', 12], // rede privada
  ['192.0.0.0', 24], // uso especial
  ['192.0.2.0', 24], // documentação
  ['192.168.0.0', 16], // rede privada
  ['198.18.0.0', 15], // testes de desempenho
  ['198.51.100.0', 24], // documentação
  ['203.0.113.0', 24], // documentação
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reservados e broadcast
] as const) {
  // Vale também para o IPv4 escrito dentro de um IPv6, como ::ffff:10.0.0.1.
  privateAddresses.addSubnet(address, prefix, 'ipv4');
}

for (const [address, prefix] of [
  ['::', 127], // endereço vazio e esta máquina
  ['64:ff9b::', 96], // NAT64: leva a um IPv4
  ['64:ff9b:1::', 48], // NAT64 local
  ['100::', 64], // descarte
  ['2001::', 32], // Teredo: leva a um IPv4
  ['2001:db8::', 32], // documentação
  ['2002::', 16], // 6to4: leva a um IPv4
  ['fc00::', 7], // rede privada
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  privateAddresses.addSubnet(address, prefix, 'ipv6');
}

export const isPrivateAddress = (ip: string): boolean =>
  privateAddresses.check(ip, isIPv6(ip) ? 'ipv6' : 'ipv4');

/** O host de uma URL, pronto para o DNS: o IPv6 vem entre colchetes. */
export const hostOf = (url: string): string => new URL(url).hostname.replace(/^\[|\]$/g, '');

/**
 * Diz se a URL leva a um endereço interno. Um domínio passa, mesmo que aponte para a rede
 * interna: isso só dá para conferir na hora de conectar, e quem confere é o `send`.
 */
export function isPrivateUrl(url: string): boolean {
  const host = hostOf(url);
  if (isIP(host)) return isPrivateAddress(host);

  // Um ponto no fim do nome não muda para onde ele leva.
  return /(^|\.)localhost\.?$/.test(host);
}
