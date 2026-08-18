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
} from '@dr.pogodin/react-native-fs';

export type SaveKind = 'photo' | 'video' | 'file';

export type SaveableMedia = {
  id?: string;
  type?: string;
  mediaUrl?: string | null;
  mediaName?: string | null;
  mediaMimeType?: string | null;
  localUri?: string | null;
};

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

function extFor(kind: SaveKind, mime?: string | null, name?: string | null): string {
  const fromName = (name || '').match(/(\.[a-zA-Z0-9]{1,8})$/);
  if (fromName) return fromName[1].toLowerCase();
  if (mime === 'image/jpeg' || mime === 'image/jpg') return '.jpg';
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/gif') return '.gif';
  if (mime === 'video/mp4') return '.mp4';
  if (mime === 'video/webm') return '.webm';
  if (kind === 'image' || kind === 'photo') return '.jpg';
  if (kind === 'video') return '.mp4';
  return '';
}

export function kindForMedia(media: SaveableMedia): SaveKind {
  const mime = media.mediaMimeType || '';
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

function toFsPath(uri: string): string {
  if (uri.startsWith('file://')) return decodeURIComponent(uri.slice('file://'.length));
  return uri;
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
  const named = safeName(opts.fileName) + (opts.fileName.includes('.') ? '' : extFor(kind, opts.mime, opts.fileName));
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
  await ensureWritePermission();
  const kind = kindForMedia(media);
  const { dir, folderLabel } = publicDir(kind);
  await ensureDir(dir);
  const fileName =
    (media.mediaName && safeName(media.mediaName)) ||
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
