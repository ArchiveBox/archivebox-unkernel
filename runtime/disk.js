import {dataDiskInfo, migrateDataDisk, openDataDisk, opfsAvailable} from 'https://cdn.jsdelivr.net/npm/unkernel@0.3.0-261202-b033dc7/dist/web.mjs';

async function openDisk(template) {
	const options = {template, size: 8 * 1024 ** 3};
	if (!self.FileSystemFileHandle?.prototype.createSyncAccessHandle || !await opfsAvailable()) {
		return openDataDisk(options);
	}

	// Keep Unkernel's default kwdata-v1 identity. Its migration copies only
	// allocated blocks and fences the old IndexedDB disk against stale writers.
	const saved = await dataDiskInfo({backend: 'opfs'});
	if (!saved.complete && !saved.inUse) {
		const previous = await dataDiskInfo();
		if (previous.fenced) throw Error('The migrated ArchiveBox disk is unavailable');
		if (previous.complete) await migrateDataDisk();
	}
	// Opening directly avoids the kernel's fallback to an empty, temporary
	// disk if storage is full or the saved collection cannot be opened.
	return openDataDisk({...options, backend: 'opfs'});
}

// Only the kernel holds this port. Keep disk I/O independent of the document
// event loop so a hidden viewer can still serve the other tabs.
self.onmessage = async ({data: {template}, ports: [port]}) => {
	try {
		const disk = await openDisk(template);
		port.onmessage = async ({data: {id, op, offset, value}}) => {
			try {
				if (op === 'read') {
					const bytes = new Uint8Array(value);
					await disk.read(offset, [bytes]);
					port.postMessage({id, bytes}, [bytes.buffer]);
					return;
				}
				if (op === 'write') await disk.write(offset, value);
				else if (op === 'flush') await disk.flush();
				else if (op === 'seal') {
					const {state, done} = disk.snapshotSeal();
					await done;
					port.postMessage({id, state});
					return;
				}
				else if (op === 'discard' || op === 'writeZeroes') await disk[op](offset, value);
				else throw Error('Unknown disk request');
				port.postMessage({id, state: disk.snapshotState()});
			} catch (error) {
				port.postMessage({id, error: String(error)});
			}
		};
		port.postMessage({size: disk.size, flags: disk.flags, state: disk.snapshotState()});
	} catch (error) {
		port.postMessage({error: String(error)});
	}
};
