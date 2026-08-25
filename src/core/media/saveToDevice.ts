import { PermissionsAndroid, Platform } from 'react-native';
import {
  DownloadDirectoryPath,
  PicturesDirectoryPath,
  DocumentDirectoryPath,
  CachesDirectoryPath,
  copyFile,
  downloadFile,
  exists,
  mkdir,
  scanFile,
  stat,
} from '@dr.pogodin/react-native-fs';

export type SaveKind = 'photo' | 'video' | 'file';

export type SaveableMedia = {
  id?: string;
  type?: string;
  mediaUrl?: string | null;
  mediaName?: string | null;
  mediaMimeType?: string | null;
  localUri?: string | null;
  fileKey?: string | null;
};

/** Never point the image/video viewer at S3 while the object is still scrambled. */
export function displayMediaUri(media: SaveableMedia): string | null {
  if (media.localUri) return media.localUri;
  if (media.fileKey) return null;
  const url = media.mediaUrl;
  if (url && !url.startsWith('p2p:')) return url;
  return null;
}

export function isUnlockingMedia(media: SaveableMedia & { pending?: boolean; uploading?: boolean }): boolean {
  return !!(media.fileKey && !media.localUri && media.mediaUrl && !media.pending && !media.uploading);
}

export type SaveResult = {
  path: string;
  uri: string;
  folderLabel: 'Photos' | 'Downloads';
};

function safeName(name: string) {
  const cleaned = String(name || 'file')
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'file';
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  apk: 'application/vnd.android.package-archive',
};

function extFromName(name?: string | null): string {
  const match = String(name || '').match(/\.([a-zA-Z0-9]{1,8})$/);
  return match ? match[1].toLowerCase() : '';
}

export function guessMime(fileName?: string | null, mime?: string | null): string {
  const given = String(mime || '').trim().toLowerCase();
  if (given && given !== 'application/octet-stream' && given !== 'application/download') {
    return given;
  }
  const ext = extFromName(fileName);
  return MIME_BY_EXT[ext] || given || 'application/octet-stream';
}

export function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return 'application/pdf';
  }
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return 'video/mp4';
  }
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return 'application/zip';
  }
  return null;
}

function extFor(kind: SaveKind, mime?: string | null, name?: string | null): string {
  const fromName = extFromName(name);
  if (fromName) return `.${fromName}`;
  const m = String(mime || '').toLowerCase();
  for (const [ext, type] of Object.entries(MIME_BY_EXT)) {
    if (type === m) return `.${ext}`;
  }
  if (m === 'image/jpg') return '.jpg';
  if (kind === 'photo') return '.jpg';
  if (kind === 'video') return '.mp4';
  return '';
}

export function namedForSave(fileName: string, mime?: string | null, kind: SaveKind = 'file'): string {
  const safe = safeName(fileName);
  const fromMime = extFor(kind, mime, null);
  if (!fromMime) return extFromName(safe) ? safe : safe;
  const base = extFromName(safe) ? safe.slice(0, safe.lastIndexOf('.')) : safe;
  return `${base}${fromMime}`;
}

export function kindForMedia(media: SaveableMedia): SaveKind {
  const mime = guessMime(media.mediaName, media.mediaMimeType);
  if (media.type === 'image' || mime.startsWith('image/')) return 'photo';
  if (media.type === 'video' || mime.startsWith('video/')) return 'video';
  return 'file';
}

function sourceUri(media: SaveableMedia): string | null {
  if (media.localUri) return media.localUri;
  const url = media.mediaUrl;
  if (url && !url.startsWith('p2p:')) return url;
  return null;
}

export function toFsPath(uri: string): string {
  if (uri.startsWith('file://')) {
    const raw = uri.slice('file://'.length);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return uri;
}

/** Copy content:// or file:// into app cache so P2P can read real bytes. */
export async function materializeLocalFile(uri: string, fileName: string): Promise<string> {
  const dest = `${CachesDirectoryPath}/chapp-src-${Date.now()}-${safeName(fileName) || 'file'}`;
  if (uri.startsWith('content://')) {
    await copyFile(uri, dest);
    return dest;
  }
  const src = toFsPath(uri);
  if (src === dest) return src;
  try {
    const info = await stat(src);
    if (info.isFile()) {
      await copyFile(src, dest);
      return dest;
    }
  } catch {
    await copyFile(uri, dest);
    return dest;
  }
  await copyFile(src, dest);
  return dest;
}

async function ensureWritePermission(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (Number(Platform.Version) >= 29) return;
  const granted = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE
  );
  if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new Error('Allow storage access to save files');
  }
}

async function uniqueDest(dir: string, fileName: string): Promise<string> {
  const safe = safeName(fileName);
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  let dest = `${dir}/${safe}`;
  let n = 1;
  while (await exists(dest)) {
    dest = `${dir}/${base}_${n}${ext}`;
    n += 1;
  }
  return dest;
}

function publicDir(kind: SaveKind): { dir: string; folderLabel: SaveResult['folderLabel'] } {
  const pictures = PicturesDirectoryPath;
  if (kind === 'photo' && pictures) {
    return { dir: `${pictures}/chapp`, folderLabel: 'Photos' };
  }
  const downloads = DownloadDirectoryPath || DocumentDirectoryPath;
  return { dir: `${downloads}/chapp`, folderLabel: 'Downloads' };
}

async function ensureDir(dir: string) {
  if (!(await exists(dir))) await mkdir(dir);
}

async function copyOrDownload(from: string, dest: string): Promise<void> {
  if (/^https?:\/\//i.test(from)) {
    const { statusCode } = await downloadFile({ fromUrl: from, toFile: dest }).promise;
    if (statusCode && statusCode >= 400) throw new Error('Download failed');
    return;
  }
  const src = toFsPath(from);
  if (src === dest) return;
  await copyFile(src, dest);
}

/** Save a local filesystem path (P2P cache, etc.) into Photos or Downloads. */
export async function saveLocalFileToPhone(opts: {
  path: string;
  fileName: string;
  mime?: string | null;
}): Promise<SaveResult> {
  await ensureWritePermission();
  const kind = kindForMedia({
    type: opts.mime?.startsWith('image/')
      ? 'image'
      : opts.mime?.startsWith('video/')
        ? 'video'
        : 'file',
    mediaMimeType: opts.mime,
    mediaName: opts.fileName,
  });
  const { dir, folderLabel } = publicDir(kind);
  await ensureDir(dir);
  const named = namedForSave(opts.fileName, opts.mime, kind);
  const dest = await uniqueDest(dir, named);
  await copyOrDownload(opts.path, dest);
  try {
    await scanFile(dest);
  } catch {
    // Gallery scan is best-effort
  }
  const uri = dest.startsWith('file://') ? dest : `file://${dest}`;
  return { path: dest, uri, folderLabel };
}

/** Save a chat image / video / file to phone storage (WhatsApp-style download). */
export async function saveMediaToPhone(media: SaveableMedia): Promise<SaveResult> {
  if (isSavedToPhone(media)) {
    return { path: '', uri: '', folderLabel: 'Downloads' };
  }
  const from = sourceUri(media);
  if (!from) throw new Error('File is not available on this phone');
  if (media.fileKey && /^https?:\/\//i.test(from) && !media.localUri) {
    throw new Error('File is still unlocking');
  }
  await ensureWritePermission();
  const kind = kindForMedia(media);
  const { dir, folderLabel } = publicDir(kind);
  await ensureDir(dir);
  const fileName =
    (media.mediaName && namedForSave(media.mediaName, media.mediaMimeType, kind)) ||
    `chapp-${media.id || Date.now()}${extFor(kind, media.mediaMimeType, media.mediaName)}`;
  let dest = await uniqueDest(dir, fileName);

  if (/^https?:\/\//i.test(from)) {
    const tmp = `${CachesDirectoryPath}/chapp-save-${Date.now()}-${safeName(fileName)}`;
    const { statusCode } = await downloadFile({ fromUrl: from, toFile: tmp }).promise;
    if (statusCode && statusCode >= 400) throw new Error('Download failed');
    await copyFile(tmp, dest);
  } else {
    await copyOrDownload(from, dest);
  }

  try {
    await scanFile(dest);
  } catch {
    // Gallery scan is best-effort
  }
  const uri = dest.startsWith('file://') ? dest : `file://${dest}`;
  markSavedToPhone(media);
  return { path: dest, uri, folderLabel };
}

const savedKeys = new Set<string>();

function mediaSaveKey(media: { id?: string; mediaUrl?: string | null }): string {
  return String(media.id || media.mediaUrl || '');
}

export function markSavedToPhone(media: { id?: string; mediaUrl?: string | null }) {
  const key = mediaSaveKey(media);
  if (key) savedKeys.add(key);
}

export function isSavedToPhone(media: SaveableMedia): boolean {
  const key = mediaSaveKey(media);
  return !!key && savedKeys.has(key);
}
