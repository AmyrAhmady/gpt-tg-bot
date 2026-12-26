type PendingAlbum<T> = {
  items: Map<number, T>;
  timer: ReturnType<typeof setTimeout>;
  flush: () => void;
};

/** Call before per-user serialization. Only the first update handles the album. */
export class AlbumCollector<T extends { message_id: number }> {
  private readonly pending = new Map<string, PendingAlbum<T>>();
  private readonly completed = new Map<string, Set<number>>();

  constructor(private readonly delayMs = 850) {}

  async collect(key: string, item: T): Promise<T[] | undefined> {
    if (this.completed.get(key)?.has(item.message_id)) return;
    const album = this.pending.get(key);
    if (album) {
      if (album.items.has(item.message_id)) return;
      album.items.set(item.message_id, item);
      clearTimeout(album.timer);
      if (album.items.size === 10) album.flush();
      else album.timer = setTimeout(album.flush, this.delayMs);
      return;
    }

    return new Promise<T[]>((resolve) => {
      const items = new Map([[item.message_id, item]]);
      const flush = () => {
        this.pending.delete(key);
        // Ignore repeats without dropping a distinct photo delayed by the network.
        this.completed.set(key, new Set([...(this.completed.get(key) ?? []), ...items.keys()]));
        if (this.completed.size > 256) this.completed.delete(this.completed.keys().next().value!);
        resolve([...items.values()].sort((a, b) => a.message_id - b.message_id));
      };
      this.pending.set(key, { items, flush, timer: setTimeout(flush, this.delayMs) });
    });
  }
}
