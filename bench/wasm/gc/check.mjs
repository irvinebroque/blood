// Each oracle is a mathematical result or a required trap, independent of
// either backend. WebAssembly passes the unsigned i64 bits as a signed BigInt.
export function checkValues(module) {
  const instance = new WebAssembly.Instance(module);
  const e = instance.exports;
  e.__wasm_call_ctors?.();
  function expect(name, args, expected) {
    let actual;
    try {
      actual = e[name](...args);
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError && expected === 'trap') return;
      throw error;
    }
    if (actual !== expected) throw new Error(name + '(' + args + ') gave ' + actual + ', expected ' + expected);
  }
  const min = -(1n << 63n);
  const max = ~min;
  const checked = n => n < min || n > max ? 'trap' : n;
  const values = [min, min + 1n, -11n, -1n, 0n, 1n, 7n, max - 7n, max - 6n, max];
  for (const x of values) {
    expect('identity', [x], x);
    expect('tree', [x], checked(x + 7n));
    expect('vector', [x], x);
    for (const y of values) {
      expect('difference', [x, y], checked(x - y));
      const sum = BigInt.asUintN(64, x) + BigInt.asUintN(64, y);
      expect('unsigned_sum', [x, y], sum > (1n << 64n) - 1n ? 'trap' : BigInt.asIntN(64, sum));
    }
  }
  for (const x of [-19, 0, 1, 17, 1000]) expect('countdown', [x], Math.min(0, x));
  // Each row contributes its width plus one for every even column.
  for (let n = 0; n <= 128; n++) {
    const sum = n * (n + 1) / 2 + Math.floor(n * n / 4);
    expect('rows', [n, -91n], BigInt(sum) - 91n);
  }
  for (const i of [0n, 1n, 2n, 3n, 4n, 5n, -1n, 1n << 32n]) {
    expect('text', [i], [206n, 187n, 65n][i] ?? 'trap');
    expect('prefix', [i], [0n, 1n, 3n, 4n].includes(i) ? i : 'trap');
  }
  for (const bits of [32, 64]) {
    const high = 1n << BigInt(bits - 1);
    const root = 1n << BigInt(bits / 2);
    const words = [-high, 1n - high, -root, -3n, -2n, -1n, 0n, 1n, 2n, 3n, root - 1n, root, high - 1n];
    const wire = n => bits === 32 ? Number(BigInt.asIntN(32, n)) : BigInt.asIntN(64, n);
    for (const signed of [true, false]) {
      const type = (signed ? 'i' : 'u') + bits;
      const value = n => signed ? n : BigInt.asUintN(bits, n);
      const result = n => value(BigInt.asIntN(bits, n)) === n ? wire(n) : 'trap';
      for (const x of words.map(value)) {
        if (signed) expect('neg_' + type, [wire(x)], result(-x));
        for (const y of words.map(value)) {
          const args = [wire(x), wire(y)];
          const invalid = y === 0n || (signed && x === -high && y === -1n);
          expect('mul_' + type, args, result(x * y));
          expect('div_' + type, args, invalid ? 'trap' : wire(x / y));
          expect('rem_' + type, args, invalid ? 'trap' : wire(x % y));
        }
      }
    }
  }
}

// An independent zigzag and length encoder supplies the input bytes. The
// decoder and encoder within the guest are both derived from bind.Pack.
export function checkPackets(module) {
  const e = new WebAssembly.Instance(module).exports;
  if (e.memory || e.blood_alloc || e.blood_free) throw new Error('unexpected linear runtime');
  function check(condition) {
    if (!condition) throw new Error('incorrect packet result');
  }
  for (const size of [1n, 2n, 3n, 17n, 65n]) {
    for (let i = 0n; i < size; i++) {
      check(e.copies(size, i) === i * 2n + BigInt(i % 3n === 0n));
      check(e.nested(size, i) === i * 10n + 2n);
    }
  }
  for (const size of [0n, 3n, 16n, 31n, 65n, 513n]) {
    for (const step of [2n, 3n, 7n]) {
      let expected = 0n;
      for (let i = 0n; i < size; i++) if (i % step !== 0n) expected += i + 1n;
      check(e.members(size, step) === expected);
    }
  }
  for (const [i, value] of [255n, 16n, 0n, 128n].entries()) {
    check(e.fixed(BigInt(i)) === value * 10n + 7n);
  }
  const words = [0n, 1n, 0xffffffffn, 1n << 32n, 0xdeadbeef01234567n, (1n << 64n) - 1n];
  for (const x of words) for (const y of words) {
    check(e.high(x, y) === BigInt.asIntN(64, (x * y) >> 64n));
  }
  const text = new TextEncoder().encode('aλxλaλaλ');
  const boundaries = [0, 1, 3, 4, 6, 7, 9, 10, 12];
  for (const i of boundaries) for (const j of boundaries) {
    for (let n = 0; n <= text.length - Math.max(i, j); n++) {
      if (!boundaries.includes(i + n) || !boundaries.includes(j + n)) continue;
      const same = text.slice(i, i + n).every((byte, k) => byte === text[j + k]);
      check(e.same(BigInt(i), BigInt(j), BigInt(n)) === Number(same));
    }
  }
  function packet(bytes) {
    const data = e.blood_gc_alloc(bytes.length);
    bytes.forEach((value, i) => e.blood_gc_set(data, i, value));
    return data;
  }
  const utf8 = new TextEncoder();
  const decode = new TextDecoder('utf-8', { fatal: true });
  const page = (value, size = 16384) => {
    const result = e.blood_gc_alloc(size);
    const n = e.page(packet(utf8.encode(JSON.stringify(value))), result);
    if (n < 0) return n;
    const bytes = Uint8Array.from({ length: n }, (_, i) => e.blood_gc_get(result, i));
    return JSON.parse(decode.decode(bytes));
  };
  // The input snapshot must outlive validation and edits to the nested copy.
  // Byte ordering differs from UTF-16 order for U+E000 and U+10000.
  const names = ['x', 'a"\nλ', '雪', '📦', '𐀀', '\ue000', 'same prefix '.repeat(20) + 'b', 'same prefix '.repeat(20) + 'a'];
  for (const n of [1, 15, 16, 32, 65, 255]) {
    for (const text of names) {
      const name = text.repeat(Math.min(n, 8));
      const first = Array.from({ length: n }, (_, i) => names[(i * 5) % names.length]);
      const sorted = [...first, name].sort((a, b) => {
        const left = utf8.encode(a), right = utf8.encode(b);
        for (let i = 0; i < Math.min(left.length, right.length); i++) {
          if (left[i] !== right[i]) return left[i] - right[i];
        }
        return left.length - right.length;
      });
      const actual = page({ rows: [first, [name]], limit: 100, name }, 65536);
      check(actual.name === name && actual.limit === name.length);
      check(JSON.stringify(actual.rows) === JSON.stringify([first, sorted]));
    }
  }
  check(page({ rows: [], name: '', limit: 1 }) === -2);
  check(page({ rows: [['x']], name: 'x', limit: 101 }) === -2);
  check(page({ rows: [['x']], name: 'y', limit: 1 }) === -2);
  check(page({ rows: [['x']], name: 'x', limit: 1 }, 1) === -3);

  // Use byte access as the independent oracle, including unaligned spans
  // and a high bit set in the i32 returned to JS.
  for (let size = 0; size <= 9; size++) {
    for (let offset = -1; offset <= size; offset++) {
      const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 37 + 119) & 255);
      const data = packet(bytes);
      if (offset >= 0 && offset + 4 <= size) {
        const view = new DataView(bytes.buffer);
        check(e.blood_gc_load_u32(data, offset) === view.getInt32(offset, true));
        e.blood_gc_store_u32(data, offset, 0xff80ab01);
        view.setUint32(offset, 0xff80ab01, true);
      } else {
        for (const action of [e.blood_gc_load_u32, e.blood_gc_store_u32]) {
          try {
            action(data, offset, 0);
            throw new Error('expected a word bounds trap');
          } catch (error) {
            if (!(error instanceof WebAssembly.RuntimeError)) throw error;
          }
        }
      }
      check(bytes.every((value, i) => e.blood_gc_get(data, i) === value));
    }
  }
  function varint(value) {
    const bytes = [];
    while (value > 127n) {
      bytes.push(Number(value & 127n) | 128);
      value >>= 7n;
    }
    return [...bytes, Number(value)];
  }
  for (const count of [0, 1, 32, 127, 128, 513]) {
    const messages = Array.from({ length: count }, (_, i) => i % 3 ? 'λ' : 'a');
    const bytes = varint(BigInt(count));
    for (const message of messages) {
      const text = new TextEncoder().encode(message);
      bytes.push(0, text.length, ...text);
    }
    const out = e.blood_gc_alloc(count);
    check(e.batch(packet(bytes), out) === count);
    check(messages.every((value, i) => e.blood_gc_get(out, i) === Number(value === messages[i - 1])));
    check(e.batch(packet(bytes.slice(0, -1)), out) === -1);
  }
  for (const id of [-(1n << 63n), -1n, 0n, 63n, 64n, (1n << 63n) - 1n]) {
    for (const count of [0, 1, 15, 16, 31, 32, 33, 64, 127, 128, 1024]) {
      const text = new TextEncoder().encode('a'.repeat(count) + '雪📦');
      const bytes = [...varint((id << 1n) ^ (id >> 63n)), ...varint(BigInt(text.length)), ...text];
      const out = e.blood_gc_alloc(bytes.length);
      const input = packet(bytes);
      check(e.roundtrip(input, out) === bytes.length);
      check(bytes.every((value, i) => e.blood_gc_get(out, i) === value));
      check(e.roundtrip(input, e.blood_gc_alloc(bytes.length - 1)) === -2);
    }
  }
  for (const bytes of [[], [128], [1, 2, 65], [0, 1, 255], [0, 0, 1]]) {
    check(e.roundtrip(packet(bytes), e.blood_gc_alloc(16)) === -1);
  }
  const out = e.blood_gc_alloc(2);
  check(e.snapshot(packet([0, 65]), out) === 65);
  check(e.blood_gc_get(out, 1) === 0);
  for (const index of [-1, 2]) {
    try {
      e.blood_gc_get(out, index);
      throw new Error('out-of-range packet read');
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
    }
  }
}
