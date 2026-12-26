import { useEffect, useState } from 'react';
import { ShareCall } from '../components/ShareCall';
import { Field, Form, Loading } from '../components/ui';
import { api, type Day, type ShopSettings, type WeeklyHours } from '../lib/api';
import { useData, useTitle } from '../lib/hooks';
import { useLive } from '../staff/StaffLive';
import { AlertSettings, AttendanceSettings } from './WorkSettings';
import { TunePicker } from './TunePicker';

const DAYS: Array<[Day, string]> = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const USUAL = { open: '10:00', close: '20:00' };
const EVERY_DAY = Object.fromEntries(DAYS.map(([d]) => [d, USUAL])) as WeeklyHours;

export function SettingsPage({ onSaved }: { onSaved: () => void }) {
  useTitle('Settings');
  const isAdmin = useLive().user.role === 'ADMIN';
  const { data, error, reload } = useData<{ shop: ShopSettings }>('/shop/settings');
  const [form, setForm] = useState<ShopSettings | null>(null);
  const [saved, setSaved] = useState(false);
  // Only the first load fills the form. Later loads, for example after connecting Telegram, must not remove what was typed.
  useEffect(() => { if (data) setForm((old) => old ?? { ...data.shop, weeklyHours: data.shop.weeklyHours ?? EVERY_DAY }); }, [data]);
  if (!data || !form) return <Loading error={error} retry={() => void reload()} />;

  const hours = form.weeklyHours!;
  const set = (change: Partial<ShopSettings>) => { setForm({ ...form, ...change }); setSaved(false); };
  const setDay = (day: Day, value: WeeklyHours[Day]) => set({ weeklyHours: { ...hours, [day]: value } });

  return (
    <>
      <div className="page-head"><div><h1>Settings</h1><p>{isAdmin ? 'Customers and the AI see these details.' : 'Only your shop admin can change these.'}</p></div></div>
      <Form action={saved ? 'Saved' : 'Save settings'} busyText="Saving" onSubmit={async () => {
        if (!isAdmin) throw new Error('Only the shop admin can change settings.');
        await api('PUT', '/shop/settings', { body: { name: form.name, phone: form.phone, description: form.description ?? '', weeklyHours: hours, aiEnabled: form.aiEnabled, ringSeconds: form.ringSeconds, keepDays: form.keepDays, ringTune: form.ringTune, callerTune: form.callerTune, recordCalls: form.recordCalls, alertEmails: form.alertEmails, alertAllCalls: form.alertAllCalls, radiusM: form.radiusM, bulkQuantity: form.bulkQuantity, bulkTotalInr: form.bulkTotalInr, ticketHours: form.ticketHours, showMore: form.showMore } });
        setSaved(true);
        onSaved();
      }}>
        <fieldset disabled={!isAdmin} className="stack">
          <h2>Shop details</h2>
          <div className="two">
            <Field label="Shop name">{(p) => <input {...p} required maxLength={120} value={form.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
            <Field label="Phone number">{(p) => <input {...p} required type="tel" maxLength={40} value={form.phone} onChange={(e) => set({ phone: e.target.value })} />}</Field>
          </div>
          <Field label="About the shop (optional)">{(p) => <textarea {...p} maxLength={500} value={form.description ?? ''} onChange={(e) => set({ description: e.target.value })} />}</Field>
        </fieldset>
        <fieldset disabled={!isAdmin} className="section">
          <h2>Opening hours</h2>
          {!data.shop.weeklyHours && <div className="note info" style={{ marginBottom: 14 }}>Not set yet. Check each day, then save.</div>}
          <div className="hours">
            {DAYS.map(([day, name]) => {
              const value = hours[day];
              return (
                <div className="hours-row" key={day}>
                  <label className="check"><input type="checkbox" checked={value !== null} onChange={(e) => setDay(day, e.target.checked ? USUAL : null)} />{name}</label>
                  {value ? (
                    <div className="row" style={{ flexWrap: 'nowrap' }}>
                      <input className="input" type="time" required aria-label={`${name} opens`} value={value.open} onChange={(e) => setDay(day, { ...value, open: e.target.value })} />
                      <span className="muted">to</span>
                      <input className="input" type="time" required aria-label={`${name} closes`} value={value.close} onChange={(e) => setDay(day, { ...value, close: e.target.value })} />
                    </div>
                  ) : <span className="muted">Closed</span>}
                </div>
              );
            })}
          </div>
        </fieldset>
        <fieldset disabled={!isAdmin} className="section stack">
          <h2>Calls</h2>
          <Field label="Ring staff for" hint="After this time, the call goes to the AI.">{(p) => (
            <select {...p} value={form.ringSeconds} onChange={(e) => set({ ringSeconds: Number(e.target.value) })}>
              {[...new Set([10, 15, 20, 30, 45, form.ringSeconds])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{s} seconds</option>)}
            </select>
          )}</Field>
          <label className="check"><input type="checkbox" checked={form.aiEnabled} onChange={(e) => set({ aiEnabled: e.target.checked })} /><span><strong>Let the AI answer when staff cannot</strong><br /><span className="muted small">If this is off, customers get a message form instead.</span></span></label>
          <label className="check"><input type="checkbox" checked={form.recordCalls} onChange={(e) => set({ recordCalls: e.target.checked })} /><span><strong>Record calls with staff</strong><br /><span className="muted small">Customers are told before they call and during the call. Please tell your staff too. Only you and the person who answered can listen.</span></span></label>
          <Field label="Delete old calls after" hint="The words, recordings, messages and finished orders are deleted too, to protect your customers. Orders and messages you have not finished always stay.">{(p) => (
            <select {...p} value={form.keepDays} onChange={(e) => set({ keepDays: Number(e.target.value) })}>
              {[...new Set([30, 60, 90, 180, 365, form.keepDays])].filter(Boolean).sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d === 365 ? '1 year' : `${d} days`}</option>)}
              <option value={0}>Never</option>
            </select>
          )}</Field>
          <p className="small muted">Your shop can take {form.maxDailyCalls} calls a day. Ask AkashaVyom Labs if you need more.</p>
        </fieldset>
        <fieldset disabled={!isAdmin} className="section stack">
          <h2>Alerts</h2>
          <Field label="Send alerts to these emails" hint="New orders, missed calls, messages and tickets. Up to 3 addresses, with commas between them. Leave empty for no emails.">{(p) => <input {...p} maxLength={400} value={form.alertEmails} onChange={(e) => set({ alertEmails: e.target.value })} />}</Field>
          <label className="check"><input type="checkbox" checked={form.alertAllCalls} onChange={(e) => set({ alertAllCalls: e.target.checked })} /><span><strong>Tell me about every call</strong><br /><span className="muted small">If this is off, you get alerts only when someone must do something.</span></span></label>
          <div className="two">
            <Field label="Bulk order from this many pieces" hint="Alerts you at once, even during the call. Leave empty to switch it off.">{(p) => <input {...p} type="number" inputMode="numeric" min={2} step={1} value={form.bulkQuantity ?? ''} onChange={(e) => set({ bulkQuantity: e.target.value === '' ? null : Number(e.target.value) })} />}</Field>
            <Field label="Or from this total in rupees">{(p) => <input {...p} type="number" inputMode="numeric" min={1} step={1} value={form.bulkTotalInr ?? ''} onChange={(e) => set({ bulkTotalInr: e.target.value === '' ? null : Number(e.target.value) })} />}</Field>
          </div>
          <Field label="Solve tickets within" hint="After this time you get a reminder while the shop is open.">{(p) => (
            <select {...p} value={form.ticketHours} onChange={(e) => set({ ticketHours: Number(e.target.value) })}>
              {[...new Set([4, 8, 24, 48, 72, 168, form.ticketHours])].sort((a, b) => a - b).map((h) => <option key={h} value={h}>{h < 24 ? `${h} hours` : h === 24 ? '1 day' : `${h / 24} days`}</option>)}
            </select>
          )}</Field>
        </fieldset>
        <fieldset disabled={!isAdmin} className="section stack">
          <h2>Receipts and order emails</h2>
          <label className="check"><input type="checkbox" checked={form.showMore} onChange={(e) => set({ showMore: e.target.checked })} /><span><strong>Show 3 more products of my shop</strong><br /><span className="muted small">At the end of the PDF and the email. Customers can tap one to call you about it. In Products you can choose which come first.</span></span></label>
        </fieldset>
        <TunePicker disabled={!isAdmin} ringTune={form.ringTune} callerTune={form.callerTune} onChange={set} />
      </Form>
      {isAdmin && <AlertSettings group={data.shop.telegramChatName} onChange={reload} />}
      {isAdmin && <AttendanceSettings shop={data.shop} onChange={async () => { await reload(); onSaved(); }} />}
      <section className="section">
        <h2>Put “Call us” on your website</h2>
        <p className="muted" style={{ marginBottom: 14 }}>Paste this where you want the button, or print the QR code. For one product, use the QR button in Products.</p>
        <ShareCall slug={form.slug} />
      </section>
    </>
  );
}
