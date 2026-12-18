// Assinatura da NTAG 424 DNA (Secure Dynamic Messaging, NXP AN12196) com UID e
// contador em texto no link: .../fidelidade.html?t=<tag>&u=<UID>&c=<contador hex>&m=<CMAC>
// O CMAC é calculado sobre mensagem vazia (SDMMACInputOffset = SDMMACOffset).

const hexToBytes = (h: string) => new Uint8Array((h.match(/../g) || []).map((x) => parseInt(x, 16)));
const bytesToHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();

// AES-128 de um bloco: CBC com IV zero, primeiros 16 bytes.
async function aesBlock(key: Uint8Array, block: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, "AES-CBC", false, ["encrypt"]);
  const out = await crypto.subtle.encrypt({ name: "AES-CBC", iv: new Uint8Array(16) }, k, block as BufferSource);
  return new Uint8Array(out).slice(0, 16);
}

function shiftSubkey(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = ((b[i] << 1) | (i < 15 ? b[i + 1] >> 7 : 0)) & 0xff;
  if (b[0] & 0x80) out[15] ^= 0x87;
  return out;
}

// AES-CMAC (RFC 4493).
export async function cmac(key: Uint8Array, msg: Uint8Array): Promise<Uint8Array> {
  const k1 = shiftSubkey(await aesBlock(key, new Uint8Array(16)));
  const k2 = shiftSubkey(k1);
  const n = Math.max(1, Math.ceil(msg.length / 16));
  const full = msg.length > 0 && msg.length % 16 === 0;
  const last = new Uint8Array(16);
  last.set(msg.slice((n - 1) * 16));
  if (!full) last[msg.length % 16] = 0x80;
  const sub = full ? k1 : k2;
  let x = new Uint8Array(16);
  for (let i = 0; i < n; i++) {
    const block = i === n - 1 ? last.map((v, j) => v ^ sub[j]) : msg.slice(i * 16, i * 16 + 16);
    x = new Uint8Array(await aesBlock(key, x.map((v, j) => v ^ block[j])));
  }
  return x;
}

// Assinatura esperada (8 bytes em hex) para UID (7 bytes) + contador (3 bytes, hex do link).
export async function sunMac(keyHex: string, uidHex: string, counterHex: string): Promise<string> {
  const sv2 = new Uint8Array([
    0x3c, 0xc3, 0x00, 0x01, 0x00, 0x80,
    ...hexToBytes(uidHex), ...hexToBytes(counterHex).reverse(),
  ]);
  const session = await cmac(hexToBytes(keyHex), sv2);
  const full = await cmac(session, new Uint8Array(0));
  return bytesToHex(full.filter((_, i) => i % 2 === 1));
}
