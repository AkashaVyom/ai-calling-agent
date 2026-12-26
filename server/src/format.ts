const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
export const formatRupees = (value: number) => rupees.format(value);

/** The same short code as on the website: the last 8 letters of the call's ID. */
export const callCode = (callId: string) => callId.slice(-8).toUpperCase();

/** Text from people must never become code inside an email. */
export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
