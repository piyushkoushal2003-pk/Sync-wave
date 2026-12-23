import { isSupportedAudioFile } from './audioEngine';

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: FileSystemEntryLike[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
}

interface DirectoryHandleLike {
  kind: 'directory' | 'file';
  name: string;
  values?: () => AsyncIterable<DirectoryHandleLike>;
  getFile?: () => Promise<File>;
}

/**
 * Recursively collects audio files from a modern File System Access DirectoryHandle.
 */
async function collectFromDirectoryHandle(
  handle: DirectoryHandleLike,
  out: File[],
  stats: { skippedNonAudio: number },
  depth = 0
): Promise<void> {
  if (depth > 5 || !handle.values) return;
  for await (const entry of handle.values()) {
    if (entry.kind === 'file' && entry.getFile) {
      try {
        const file = await entry.getFile();
        if (isSupportedAudioFile(file)) {
          out.push(file);
        } else {
          stats.skippedNonAudio += 1;
        }
      } catch {
        // Skip unreadable files
      }
    } else if (entry.kind === 'directory') {
      await collectFromDirectoryHandle(entry, out, stats, depth + 1);
    }
  }
}

export type FolderPickResult =
  | { files: File[]; skippedNonAudio: number }
  | 'cancelled'
  | null;

/**
 * Attempts to open the native OS folder picker via showDirectoryPicker (Chrome/Edge desktop).
 * Returns null if unsupported or blocked (e.g. inside an iframe), so caller falls back to <input webkitdirectory>.
 */
export async function pickFolderViaFileSystemApi(): Promise<FolderPickResult> {
  const win = window as unknown as {
    showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<DirectoryHandleLike>;
  };
  if (typeof win.showDirectoryPicker !== 'function') {
    return null;
  }
  try {
    const dirHandle = await win.showDirectoryPicker({ mode: 'read' });
    const collected: File[] = [];
    const stats = { skippedNonAudio: 0 };
    await collectFromDirectoryHandle(dirHandle, collected, stats);
    collected.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { files: collected, skippedNonAudio: stats.skippedNonAudio };
  } catch (err) {
    // User clicked Cancel -> do NOT trigger fallback picker
    if (err instanceof DOMException && err.name === 'AbortError') {
      return 'cancelled';
    }
    // SecurityError inside cross-origin iframe -> fall back to <input webkitdirectory>
    return null;
  }
}

function readAllDirectoryEntries(entry: FileSystemEntryLike): Promise<FileSystemEntryLike[]> {
  return new Promise((resolve) => {
    const reader = entry.createReader?.();
    if (!reader) {
      resolve([]);
      return;
    }
    const all: FileSystemEntryLike[] = [];
    const nextBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(all);
            return;
          }
          all.push(...batch);
          nextBatch();
        },
        () => resolve(all)
      );
    };
    nextBatch();
  });
}

async function collectFromWebkitEntry(
  entry: FileSystemEntryLike,
  out: File[],
  depth = 0
): Promise<void> {
  if (depth > 5) return;
  if (entry.isFile && entry.file) {
    await new Promise<void>((resolve) => {
      entry.file!(
        (file) => {
          if (isSupportedAudioFile(file)) {
            out.push(file);
          }
          resolve();
        },
        () => resolve()
      );
    });
    return;
  }
  if (entry.isDirectory) {
    const children = await readAllDirectoryEntries(entry);
    for (const child of children) {
      await collectFromWebkitEntry(child, out, depth + 1);
    }
  }
}

/**
 * Extracts all supported audio files from a DragEvent DataTransfer (supporting both files and dropped folders).
 */
export async function extractAudioFilesFromDrop(dataTransfer: DataTransfer): Promise<File[]> {
  const collected: File[] = [];
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];

  const entries: FileSystemEntryLike[] = [];
  for (const item of items) {
    const withEntry = item as DataTransferItem & {
      webkitGetAsEntry?: () => FileSystemEntryLike | null;
    };
    const entry = withEntry.webkitGetAsEntry?.();
    if (entry) {
      entries.push(entry);
    }
  }

  if (entries.length > 0) {
    for (const entry of entries) {
      await collectFromWebkitEntry(entry, collected);
    }
  } else if (dataTransfer.files) {
    for (const file of Array.from(dataTransfer.files)) {
      if (isSupportedAudioFile(file)) {
        collected.push(file);
      }
    }
  }

  return collected.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
