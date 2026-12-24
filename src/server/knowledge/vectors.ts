/** Normalised vectors of one site in one block of memory. */
export class VectorIndex {
  private data: Float32Array;
  private ids: number[] = [];
  private readonly rows = new Map<number, number>();

  constructor(
    readonly dims: number,
    capacity = 256,
  ) {
    this.data = new Float32Array(dims * Math.max(capacity, 16));
  }

  get size(): number {
    return this.ids.length;
  }

  set(id: number, vector: Float32Array): void {
    if (vector.length !== this.dims) return;
    let row = this.rows.get(id);
    if (row === undefined) {
      row = this.ids.length;
      if ((row + 1) * this.dims > this.data.length) {
        const grown = new Float32Array(this.data.length * 2);
        grown.set(this.data);
        this.data = grown;
      }
      this.ids.push(id);
      this.rows.set(id, row);
    }
    this.data.set(vector, row * this.dims);
  }

  delete(id: number): void {
    const row = this.rows.get(id);
    if (row === undefined) return;
    const last = this.ids.length - 1;
    const moved = this.ids[last]!;
    this.data.copyWithin(row * this.dims, last * this.dims, (last + 1) * this.dims);
    this.ids[row] = moved;
    this.rows.set(moved, row);
    this.ids.pop();
    this.rows.delete(id);
  }

  similarity(id: number, query: Float32Array): number | null {
    const row = this.rows.get(id);
    return row === undefined || query.length !== this.dims ? null : this.dot(row * this.dims, query);
  }

  /** The nearest entries and the average similarity of all, which tells how much a similarity is worth. */
  search(query: Float32Array, limit: number): { hits: { id: number; similarity: number }[]; mean: number } {
    if (query.length !== this.dims || this.size === 0) return { hits: [], mean: 0 };
    const all = new Float32Array(this.size);
    let sum = 0;
    for (let row = 0; row < all.length; row++) {
      all[row] = this.dot(row * this.dims, query);
      sum += all[row]!;
    }
    const cutoff = all.length > limit ? Float32Array.from(all).sort()[all.length - limit]! : -Infinity;
    const hits: { id: number; similarity: number }[] = [];
    for (let row = 0; row < all.length; row++) {
      if (all[row]! >= cutoff) hits.push({ id: this.ids[row]!, similarity: all[row]! });
    }
    hits.sort((a, b) => b.similarity - a.similarity);
    return { hits: hits.slice(0, limit), mean: sum / all.length };
  }

  private dot(offset: number, query: Float32Array): number {
    const { data, dims } = this;
    let a = 0;
    let b = 0;
    let c = 0;
    let d = 0;
    const end = dims - (dims % 4);
    // Four sums at a time run about twice as fast as one.
    for (let i = 0; i < end; i += 4) {
      a += data[offset + i]! * query[i]!;
      b += data[offset + i + 1]! * query[i + 1]!;
      c += data[offset + i + 2]! * query[i + 2]!;
      d += data[offset + i + 3]! * query[i + 3]!;
    }
    for (let i = end; i < dims; i++) a += data[offset + i]! * query[i]!;
    return a + b + c + d;
  }
}
