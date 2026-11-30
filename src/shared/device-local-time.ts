/** Local wall time and the offset at that instant, including daylight-saving changes. */
export function formatDeviceLocalTime(instant: Date) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = instant.toLocaleDateString('en-CA', { timeZone });
  const clock = instant.toLocaleTimeString('en-GB', { timeZone, hour12: false });
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone }).format(instant);
  const minutes = -instant.getTimezoneOffset();
  const absolute = Math.abs(minutes);
  const offset = `${minutes < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
  return `${date} ${weekday} ${clock}, time zone ${timeZone} (UTC${offset})`;
}
