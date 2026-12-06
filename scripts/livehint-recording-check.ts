/** Read-only provider inventory, no media download or new recording. Never print credentials/phone numbers. */
import twilio from "twilio";
const ids = ["CA6c636c6c75c62953b8d0533448d44d4c", "CA1389e990257c7e6d14eb756f7355ab60"];
async function main() {
  const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
  for (let i = 0; i < ids.length; i++) {
    try {
      const recordings = await client.calls(ids[i]).recordings.list({ limit: 10 });
      console.log(JSON.stringify({ sourceCall: i + 1, count: recordings.length,
        recordings: recordings.map(r => ({ status: r.status, channels: r.channels, durationSeconds: r.duration })) }));
    } catch (e: any) { console.log(JSON.stringify({ sourceCall: i + 1, available: null, errorCode: e.code ?? "UNAVAILABLE" })); }
  }
}
void main();
