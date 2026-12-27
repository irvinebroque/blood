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
  for (const i of [0n, 1n, 2n, 3n, 4n, 5n, -1n, 1n << 32n]) {
    expect('text', [i], [206n, 187n, 65n][i] ?? 'trap');
    expect('prefix', [i], [0n, 1n, 3n, 4n].includes(i) ? i : 'trap');
  }
}
