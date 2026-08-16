import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Video from 'react-native-video';
import FileViewer from 'react-native-file-viewer';
import {
  CachesDirectoryPath,
  downloadFile,
  exists,
} from '@dr.pogodin/react-native-fs';
import type { LocalMessage } from '../../core/state/ChatContext';
import { colors, spacing } from '../../theme';

function mediaUri(message: LocalMessage): string | null {
  if (message.localUri) return message.localUri;
  const url = message.mediaUrl;
  if (url && !url.startsWith('p2p:')) return url;
  return null;
}

function toFsPath(uri: string): string {
  if (uri.startsWith('file://')) return decodeURIComponent(uri.slice('file://'.length));
  return uri;
}

function safeName(name: string) {
  return String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
}

export function isVisualMedia(message: {
  type?: string;
  mediaMimeType?: string | null;
}): boolean {
  if (message.type === 'image' || message.type === 'video') return true;
  const mime = message.mediaMimeType || '';
  return mime.startsWith('image/') || mime.startsWith('video/');
}

function isRemoteHttp(uri: string): boolean {
  return /^https?:\/\//i.test(uri);
}

/** Download a remote file to cache (or reuse a local path), then open it with the system app. */
export async function openDocument(message: LocalMessage): Promise<void> {
  const uri = mediaUri(message);
  if (!uri) throw new Error('File is not on this phone');

  let path = uri;
  if (isRemoteHttp(uri)) {
    const dest = `${CachesDirectoryPath}/chapp-open-${message.id || Date.now()}-${safeName(
      message.mediaName || 'file'
    )}`;
    if (!(await exists(dest))) {
      const { statusCode } = await downloadFile({ fromUrl: uri, toFile: dest }).promise;
      if (statusCode && statusCode >= 400) {
        throw new Error('Download failed');
      }
    }
    path = dest;
  } else {
    path = toFsPath(uri);
  }

  await FileViewer.open(path, {
    displayName: message.mediaName || 'File',
    showOpenWithDialog: true,
  });
}

export function MediaViewer({
  message,
  onClose,
}: {
  message: LocalMessage | null;
  onClose: () => void;
}) {
  const [videoError, setVideoError] = useState(false);
  const uri = message ? mediaUri(message) : null;
  const isVideo =
    message?.type === 'video' || (message?.mediaMimeType || '').startsWith('video/');

  useEffect(() => {
    setVideoError(false);
  }, [message?.id]);

  return (
    <Modal
      visible={!!message && !!uri}
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent>
      <StatusBar barStyle="light-content" backgroundColor="#000" />
      <View style={styles.root}>
        <SafeAreaView style={styles.header} edges={['top']}>
          <Pressable onPress={onClose} hitSlop={12} style={styles.closeBtn}>
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
          <Text style={styles.title} numberOfLines={1}>
            {message?.mediaName || (isVideo ? 'Video' : 'Photo')}
          </Text>
          <View style={{ width: 64 }} />
        </SafeAreaView>

        <View style={styles.body}>
          {isVideo && uri && !videoError ? (
            <Video
              source={{ uri }}
              style={styles.video}
              controls
              resizeMode="contain"
              paused={false}
              onError={() => setVideoError(true)}
            />
          ) : null}
          {isVideo && videoError ? (
            <Text style={styles.error}>Could not play this video</Text>
          ) : null}
          {!isVideo && uri ? (
            <Image source={{ uri }} style={styles.image} resizeMode="contain" />
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

export function OpeningOverlay({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <View pointerEvents="auto" style={styles.openingHost}>
      <View style={styles.openingCard}>
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.openingText}>Opening…</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  closeBtn: {
    width: 64,
    paddingVertical: 8,
  },
  closeText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  title: {
    flex: 1,
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  video: {
    width: '100%',
    height: '100%',
  },
  error: {
    color: '#fff',
    fontSize: 15,
  },
  openingHost: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 50,
  },
  openingCard: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingHorizontal: 22,
    paddingVertical: 18,
    alignItems: 'center',
    gap: 10,
    minWidth: 140,
  },
  openingText: {
    color: colors.textPrimary,
    fontWeight: '600',
  },
});
