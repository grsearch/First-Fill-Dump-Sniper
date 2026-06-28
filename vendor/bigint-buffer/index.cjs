'use strict';

function assertBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('buffer must be a Buffer');
}

function assertOutput(num, width) {
  if (typeof num !== 'bigint' || num < 0n) throw new RangeError('num must be a non-negative bigint');
  if (!Number.isSafeInteger(width) || width < 0) throw new RangeError('width must be a non-negative safe integer');
  if (num >= (1n << BigInt(width * 8))) throw new RangeError('num does not fit in width');
}

function toBigIntLE(buffer) {
  assertBuffer(buffer);
  let value = 0n;
  for (let index = buffer.length - 1; index >= 0; index--) value = (value << 8n) | BigInt(buffer[index]);
  return value;
}

function toBigIntBE(buffer) {
  assertBuffer(buffer);
  let value = 0n;
  for (const byte of buffer) value = (value << 8n) | BigInt(byte);
  return value;
}

function toBufferLE(num, width) {
  assertOutput(num, width);
  const output = Buffer.alloc(width);
  let value = num;
  for (let index = 0; index < width; index++) { output[index] = Number(value & 255n); value >>= 8n; }
  return output;
}

function toBufferBE(num, width) {
  assertOutput(num, width);
  const output = Buffer.alloc(width);
  let value = num;
  for (let index = width - 1; index >= 0; index--) { output[index] = Number(value & 255n); value >>= 8n; }
  return output;
}

exports.toBigIntLE = toBigIntLE;
exports.toBigIntBE = toBigIntBE;
exports.toBufferLE = toBufferLE;
exports.toBufferBE = toBufferBE;
