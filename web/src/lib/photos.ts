import { serverUrl } from './api';

export const MAX_PHOTOS = 5;
const LONGEST = 1200;
const MAX_BYTES = 430 * 1024;

export const photoUrl = (id: string, small = false) => `${serverUrl()}/api/public/photos/${id}${small ? '/small' : ''}`;

/** Makes a phone photo small before it is sent, so it is fast on mobile data and does not fill the database. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  if (file.size > 40 * 1024 * 1024) throw new Error('This photo is too big. Please choose one up to 40 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new Error(`${file.name}: this browser cannot open the photo. Please use a JPG or PNG.`);
    });
    for (const longest of [LONGEST, 960, 720]) {
      const scale = Math.min(1, longest / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const pen = canvas.getContext('2d')!;
      pen.fillStyle = '#ffffff'; // A see-through PNG gets a white background, not a black one.
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
    throw new Error(`${file.name}: we could not make this photo small enough.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
