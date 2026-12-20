// Loads the Rust core (core.wasm) and exposes a tiny JSON RPC over its ABI.
// Works in the extension service worker and in Node.js (tests).

export function createCoreFromInstance(instance) {
  const ex = instance.exports;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8');

  function writeBytes(bytes) {
    const ptr = ex.alloc(bytes.length);
    if (bytes.length) {
      new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
    }
    return ptr;
  }

  function call(op, data = {}) {
    const opBytes = encoder.encode(op);
    const jsonBytes = encoder.encode(JSON.stringify(data ?? {}));
    const opPtr = writeBytes(opBytes);
    const jsonPtr = writeBytes(jsonBytes);
    let resultPtr = 0;
    let resultLen = 0;
    let text = '';
    try {
      resultPtr = ex.call(opPtr, opBytes.length, jsonPtr, jsonBytes.length);
      resultLen = ex.last_len();
      text = decoder.decode(new Uint8Array(ex.memory.buffer, resultPtr, resultLen));
    } finally {
      if (opPtr) ex.dealloc(opPtr, opBytes.length);
      if (jsonPtr) ex.dealloc(jsonPtr, jsonBytes.length);
      if (resultPtr) ex.dealloc(resultPtr, resultLen);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Core returned invalid JSON for "${op}": ${text.slice(0, 200)}`);
    }
    if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string') {
      throw new Error(parsed.error);
    }
    return parsed;
  }

  return { call };
}

export async function createCore(wasmBytes) {
  const bytes = wasmBytes instanceof ArrayBuffer
    ? wasmBytes
    : wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return createCoreFromInstance(instance);
}
