import {AgentError} from './errors.js';
import {isRecord} from './util.js';

// agy can return end_turn for the previous session/prompt as soon as it
// receives a steering prompt. Only the last outstanding response ends the turn.
export class AntigravityPromptTurn {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly terminal = Promise.withResolvers<unknown>();
  readonly result = this.terminal.promise;

  constructor(first: Promise<unknown>) {
    this.track(first);
  }

  private track(request: Promise<unknown>) {
    this.pending.add(request);
    void request.then(value => {
      this.pending.delete(request);
      if (!this.pending.size) this.terminal.resolve(value);
    }, error => {
      this.pending.delete(request);
      if (!this.pending.size) this.terminal.reject(error);
    });
  }

  async steer(send: () => Promise<unknown>): Promise<void> {
    if (this.pending.size !== 1) {
      throw new AgentError('TURN_PRECONDITION_FAILED', 'The native turn finished or another input is awaiting handoff');
    }
    const [previous] = this.pending;
    const next = send();
    this.track(next);
    // A handoff can acknowledge either RPC. Keep tracking the remaining RPC
    // even if the caller times out, without replaying the message.
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AgentError('ACP_TIMEOUT', 'Steering outcome unknown; do not replay')), 10000);
        timer.unref();
      });
      const receipt = await Promise.race([previous!, next, timeout]);
      if (!isRecord(receipt) || receipt.stopReason !== 'end_turn') {
        throw new AgentError('ACP_RESULT_INVALID', 'Native steering was not confirmed');
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
