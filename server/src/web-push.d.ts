declare module 'web-push' {
  export function sendNotification(
    device: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { TTL: number; urgency: 'high'; timeout: number; vapidDetails: { subject: string; publicKey: string; privateKey: string } }
  ): Promise<unknown>;
}
