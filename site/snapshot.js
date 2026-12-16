import {decodeSnapshotStream, encodeSnapshot} from '@wasmdroid/js/core/snapshot.ts';

// Use the SDK's own format, including the display, renderer and disk
// generations. OPFS files are private to this origin and never enter the
// Cache Storage paths used for sharing stock images.
export async function readSnapshot(name) {
  try {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle(name)).getFile();
    if (file.size) return await decodeSnapshotStream(file.stream());
  } catch (error) {
    if (error.name !== 'NotFoundError') console.warn('Reading VM snapshot', error);
  }
}

// A hidden VM must stay at its saved generation. Otherwise a single
// background disk write invalidates the RAM before the tab even closes.
export function saveOnHide(vm, name, quiet) {
  let saving, resume, hidden;
  async function save() {
    const undo = await quiet?.(vm);
    try {
      if (!hidden) return;
      await vm.snapshot({
        commitTimeoutMs: 60000,
        async commit(snapshot, signal) {
          const root = await navigator.storage.getDirectory();
          const file = await root.getFileHandle(name, {create: true});
          const bytes = encodeSnapshot(snapshot);
          const stream = await file.createWritable();
          try {
            // Bound the extra copy made by each browser file write.
            for (let i = 0; i < bytes.length; i += 16 * 1024 ** 2) {
              signal.throwIfAborted();
              await stream.write(bytes.subarray(i, i + 16 * 1024 ** 2));
            }
            signal.throwIfAborted();
            await stream.close();
          } catch (error) {
            await stream.abort().catch(() => {});
            throw error;
          }
        },
        hold() {
          if (!hidden) return 'continue';
          return new Promise(resolve => { resume = () => resolve('continue'); });
        },
      });
    } finally {
      await undo?.();
    }
  }
  return value => {
    hidden = value;
    if (!hidden) resume?.();
    else if (!saving) saving = save().catch(error => console.warn('Saving VM snapshot', error))
      .finally(() => { saving = resume = null; });
  };
}
