import { DevLiveClient, type DevLiveConfig, type LiveSocketFactory } from "../../secretaryLab/devLiveClient";
import { ChatError } from "../contracts";
import { MODEL, VOICE, requireHintFoxAccess } from "./policy";

/** Owner-bound HintFox only. Default DevLiveClient used by benches remains Dev-only. */
export class HintFoxLiveTransport extends DevLiveClient {
  constructor(config: DevLiveConfig, receive: (event: any) => void, private owner: boolean,
    socketFactory?: LiveSocketFactory) {
    super(config, receive, socketFactory);
  }
  protected override authorizeConnect() {
    requireHintFoxAccess();
    if (!this.owner) throw new ChatError("OWNER_ONLY", 403);
    const c = this.config;
    if (c.model !== MODEL || c.audio.output.voice !== VOICE || c.audio.format.type !== "audio/pcm" ||
        c.audio.format.rate !== 24000 || c.store !== false || c.delegation.type !== "client" ||
        (c.delegation as any).responses || c.input.length !== 0)
      throw new ChatError("HINTFOX_TRANSPORT_SCOPE_MISMATCH", 403);
  }
}
