// An example, not a product: api.example.com does not exist. The plugin gets an id for the sound, never the
// sound; the app puts it into the request.
const failed = (code) => ({ status: 'error', error: { code } });
// Time is counted in ticks, 254016000000 to a second, and travels as text because it outgrows a number.
const ticks = (seconds) => String(BigInt(Math.round(seconds * 1000)) * 254016000n);

export default async function transcribe({ audio, language }, host) {
  let answer;
  try {
    answer = await host.http({
      url: 'https://api.example.com/transcribe',
      method: 'POST',
      multipart: [...(language ? [{ name: 'language', text: language }] : []), { name: 'file', audio: audio.id }],
    });
  } catch {
    return failed('provider_unavailable');
  }
  if (answer.status === 429 || answer.status >= 500) return failed('provider_unavailable');
  if (answer.status !== 200) return failed('provider_rejected');
  try {
    const segments = JSON.parse(answer.body).segments.map(({ start, end, text }) => (
      { startTicks: ticks(start), endTicks: ticks(end), text: text.trim() }));
    return { status: 'ok', artifact: { segments } };
  } catch {
    return failed('provider_rejected');
  }
}
