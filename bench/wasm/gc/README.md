# Experimental WasmGC libraries

```sh
blood build mypackage --target wasmgc --emit cdylib -o app.wasm
```

This build-only target uses the wasm32-unknown language profile. It links checked BIR and
emits a standalone Wasm module directly, without Clang, wasm-ld, an allocator or linear
memory. The module exports the selected library functions. External services become
`env` imports with the declared names. As with wasm32, enable imports with
`common: Link { ld_flags: ["--allow-undefined"] }`. A JavaScript host can wrap these
imports in `WebAssembly.Suspending` and exports in `WebAssembly.promising` for JSPI.

The emitter reuses a Wasm local when its previous value is dead and its
Wasm type matches. It traces live values through predecessors, including
loop edges, and keeps mutable parameters live through each return.
Forward edges use direct branches. Only the entry and destinations of
backward edges appear in the dispatch table. Acyclic functions laid out
in forward order need no dispatcher.

The experiment supports records, variant matching, recursive enums and a subset
of integer code. Checked 32-bit and 64-bit arithmetic includes addition,
subtraction, multiplication, division, remainder and signed negation. As in
Blood, both signed division and remainder trap on the minimum value and -1.
It also supports unsigned 64-bit high multiplication, rotates and checked shifts.
Internal calls can use closures with statically known code targets and captured
values. A `std.cell.Cell` uses a mutable GC field. Its address can only be used
for cell loads and stores.

The backend can construct, grow and copy vectors of 32-bit and 64-bit integers,
bytes, booleans, strings, records, tuples and enum values. Each BIR copy
gets independent storage for mutable data, including vectors nested in
records and other vectors. Immutable fields can share references. Updates
to indexed record fields preserve the other fields. The backend also supports
fixed arrays, borrowed slices, UTF-8 comparison, concatenation and views.
Byte and word lane operations used by UTF-8 validation, UTF-16 conversion,
copying and sets use scalar operations over GC arrays. String comparison
orders the unsigned UTF-8 bytes of each view. Mutable scalar, record and buffer parameters
return their updated value as an extra internal Wasm result. Ownership and type
checks run before emission. Failure branches stay in the generated control flow.
A Wasm trap carries no Blood diagnostic payload in this backend.

Unsupported operations fail the build. These include arbitrary C bindings,
exported mutable scalar parameters, arena allocation, floating point,
repeated initialization with a mutable element and many standard library operations.
Allocation budgets require a proof that the function and its direct and transitive
callees use only scalars and no imports. Work and runtime budgets are unsupported.
There is no automatic fallback to the linear-memory backend.

## Host references

On WasmGC, a direct opaque FFI handle (a transparent struct with a single
private u64) used as an import or export parameter or result is an externref.
The nominal Blood types still distinguish handles. No linear memory,
pointer arithmetic or integer handle table is needed. Attempting to read or
construct the raw field of such a type fails the build. A null argument
traps before the export runs. A null import result traps after the call.
Never retry an effect solely because of this trap.

Use a linear wrapper for resources with a single consumer. A plain FFI
handle alone does not enforce linear ownership. The host must check scope
and kind at dispatch because JavaScript can supply arbitrary references.
Nullable handles, wrapped ABI handles, arrays of direct handles and
projected updates of direct handles are outside this subset. No guarantee
of persistence across instances or processes follows from this representation.

## Managed records across a suspension

An exported function can return or receive a plain @repr(C) record of
public 32-bit or 64-bit integer fields. On WasmGC the record crosses as
a typed GC reference. No C memory layout is exposed. The host can retain
it and pass it back after an await. Null traps before the function runs.
Mutable cells, restricted fields, private fields, nested records and linear
capabilities are excluded. Wasm heap types are structural. A host that
needs one-shot resumption must check the issuing scope and consume each
frame before re-entry.

An explicit continuation can store its step and live words in this record.
Blood code chooses where to save and resume. No stack is captured by the
compiler in this mode. JSPI remains available for calls that suspend
inside an ordinary Blood function.

## Host calls

Imports and exports also accept 32-bit and 64-bit integer signatures or the byte
packet signature `(input: [u8], mut output: [u8]) -> i32`. The latter becomes
`(eqref, eqref) -> i32`. The host passes two distinct opaque GC objects and
interprets the result according to the Blood function's own contract.

For an owned byte result, select a public Blood function by its fully
qualified name, for example
`blood build app.reply --target wasmgc --emit cdylib -o app.wasm`.

```blood
namespace app

pub fn reply(input: [u8]) -> buf<u8> {
    let bytes = std.buf.new<u8>()
    bytes.push(0)
    for b in input { bytes.push(b) }
    bytes
}
```

The Wasm export `app.reply` has type `(eqref) -> eqref`. Pass one input
packet and read the returned packet with the same helpers as the input.
Use its logical length even when the underlying array has spare capacity.
Blood owns the result through the return and JavaScript can retain the
opaque packet after the call. This entry needs no `@export` annotation.
Package builds keep selecting C-compatible exports. Applications own
their input and result limits, including any framing bytes.

For packet modules, `blood_gc_alloc(n)` creates a zero-filled packet.
`blood_gc_len(packet)` returns its byte count. Use
`blood_gc_get(packet, index)` and `blood_gc_set(packet, index, value)` for
individual bytes. For four bytes at a time, use
`blood_gc_load_u32(packet, offset)` and `blood_gc_store_u32(packet, offset, value)`.
Offsets count bytes and may be unaligned. Both functions use little-endian
order and transfer the bits of a Wasm i32. All accesses check the full span
against the logical slice length before reading or writing. Keep inputs read-only and
use each service's output only until the call returns or resumes. The
trusted host is responsible for those borrow rules. JavaScript references
keep the objects alive across suspension. There is no explicit free.

## Build and test

Use a compiler built from this branch and its matching standard library. From the
repository root, with the seed compiler on PATH, build both into an empty directory.

```sh
mkdir -p scratch/std-store
blood build --dev blood.drive.main -o scratch/blood
BLOOD_STD_STORE=0 scratch/blood build --std-store "$PWD/scratch/std-store"
```

To test the [values package](values/src/values.blood) outside the compiler workspace,
run the following from this directory. The comparison with `wasm32-unknown` needs
Clang with wasm32 support and wasm-ld. The WasmGC build can run on its own.

```sh
compiler="$PWD/../../../scratch/blood"
work=$(mktemp -d)
cp -R values "$work/"
for target in wasmgc wasm32-unknown; do
    (cd "$work/values" && "$compiler" build values --target "$target" --emit cdylib -o "$work/$target.wasm")
    node --input-type=module -e '
        import { readFileSync } from "node:fs"
        import { checkValues } from "./check.mjs"
        checkValues(new WebAssembly.Module(readFileSync(process.argv[1])))
    ' "$work/$target.wasm"
done
```

Both modules must agree with the same independent arithmetic, UTF-8 and view
expectations. The checks include signed overflow, unsigned carry, division by
zero, exact products near the signed and unsigned limits, out-of-range
indices with high bits set, a mid-code-point slice, a recursive tree, a loop and
a borrowed vector slice after growth. The nested-loop check compares updates
to a mutable parameter with a closed-form sum for 129 different row counts.
Run `blood test compiler/emit/wasmgc/locals_tests.blood` and
`blood test compiler/drive/build/wasmgc_tests.blood` from the repository root.

The [packet fixture](packets/src/packets.blood) exercises derived `bind.Pack`
codecs, invalid packets, output bounds, equality of UTF-8 views at different
offsets, a string copied from a mutable slice, nested copies followed by
mutations, fixed byte constants, set growth and removal, high multiplication
and decoding batches of records. Its JSON page test compares UTF-8 ordering,
UTF-16 lengths and nested edits against a JavaScript oracle, including long
common prefixes and supplementary characters. From the same directory
with the same compiler and work directory, run

```sh
cp -R packets "$work/"
(cd "$work/packets" && "$compiler" build packets --target wasmgc --emit cdylib -o "$work/packets.wasm")
node --input-type=module -e '
    import { readFileSync } from "node:fs"
    import { checkPackets } from "./check.mjs"
    checkPackets(new WebAssembly.Module(readFileSync(process.argv[1])))
' "$work/packets.wasm"
```
