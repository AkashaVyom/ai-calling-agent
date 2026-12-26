export interface Place { lat: number; lng: number; accuracy: number }

/** Reads the position once. Nothing keeps following the person. */
export function readPlace(): Promise<Place> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('This browser cannot read your location. Please ask your admin to punch you in.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      (err) => reject(new Error(err.code === err.PERMISSION_DENIED
        ? 'Your browser is blocking the location. Tap the icon beside the web address, allow location, then try again.'
        : 'We could not find your location. Turn on location, stand near the door and try again. If it still fails, ask your admin.')),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }
    );
  });
}
