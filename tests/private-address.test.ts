import { isIPv6 } from 'node:net';
import { expect, it } from 'vitest';
import { isPrivateUrl } from '../src/endpoints/private-address.ts';

/** Como o endereço aparece em uma URL: IPv6 vai entre colchetes. */
const urlOf = (ip: string) => `http://${isIPv6(ip) ? `[${ip}]` : ip}`;

it.each([
  ['esta rede', '0.0.0.0', '0.255.255.255'],
  ['rede privada 10', '10.0.0.0', '10.255.255.255'],
  ['CGNAT', '100.64.0.0', '100.127.255.255'],
  ['esta máquina', '127.0.0.0', '127.255.255.255'],
  ['link-local, com os metadados da AWS', '169.254.0.0', '169.254.255.255'],
  ['rede privada 172', '172.16.0.0', '172.31.255.255'],
  ['rede privada 192', '192.168.0.0', '192.168.255.255'],
  ['testes de desempenho', '198.18.0.0', '198.19.255.255'],
  ['multicast e reservados', '224.0.0.0', '255.255.255.255'],
  ['esta máquina, em IPv6', '::', '::1'],
  ['IPv4 embutido em IPv6', '::ffff:10.0.0.0', '::ffff:10.255.255.255'],
  ['IPv4 embutido pelo NAT64', '64:ff9b::', '64:ff9b::ffff:ffff'],
  ['IPv4 embutido pelo 6to4', '2002::', '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['rede privada, em IPv6', 'fc00::', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['link-local, em IPv6', 'fe80::', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['multicast, em IPv6', 'ff00::', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
])('recusa %s', (_name, first, last) => {
  expect(isPrivateUrl(urlOf(first))).toBe(true);
  expect(isPrivateUrl(urlOf(last))).toBe(true);
});

it.each([
  '1.0.0.0',
  '9.255.255.255',
  '11.0.0.0',
  '100.63.255.255',
  '100.128.0.0',
  '126.255.255.255',
  '128.0.0.0',
  '169.253.255.255',
  '169.255.0.0',
  '172.15.255.255',
  '172.32.0.0',
  '192.167.255.255',
  '192.169.0.0',
  '198.17.255.255',
  '198.20.0.0',
  '223.255.255.255',
  '::ffff:8.8.8.8',
  '2001:4860:4860::8888',
  '2606:4700:4700::1111',
])('aceita o endereço público %s', (ip) => {
  expect(isPrivateUrl(urlOf(ip))).toBe(false);
});

it.each([
  'http://2130706433',
  'http://0x7f.1',
  'http://017700000001',
  'http://127.1',
  'http://127.0.0.1.',
  'http://localhost',
  'http://LOCALHOST',
  'http://localhost.',
  'http://api.localhost',
])('reconhece %s como esta máquina', (url) => {
  expect(isPrivateUrl(url)).toBe(true);
});

it.each(['example.com', 'localhost.example.com', 'meulocalhost', '10.example.com'])(
  'não julga o domínio %s, que só o envio consegue conferir',
  (hostname) => {
    expect(isPrivateUrl(`http://${hostname}`)).toBe(false);
  },
);
