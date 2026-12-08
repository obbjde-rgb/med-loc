export function isPictureInPictureSupported(): boolean {
  return typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);
}

export async function togglePictureInPicture(video: HTMLVideoElement | null | undefined): Promise<boolean> {
  if (!video || !isPictureInPictureSupported()) return false;
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
      return false;
    }
    if (video.disablePictureInPicture) video.disablePictureInPicture = false;
    await video.requestPictureInPicture();
    return true;
  } catch {
    return Boolean(document.pictureInPictureElement);
  }
}

export function isInPictureInPicture(video?: HTMLVideoElement | null): boolean {
  if (typeof document === 'undefined') return false;
  if (!document.pictureInPictureElement) return false;
  return video ? document.pictureInPictureElement === video : true;
}
