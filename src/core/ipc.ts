import type { Serializable } from 'node:child_process';

type Channel = {
  connected: boolean;
  send?: (message: Serializable, callback: (error: Error | null) => void) => boolean;
};

/** The peer can disconnect between the connected check and the actual write.
 * A callback keeps EPIPE/ERR_IPC_CHANNEL_CLOSED from becoming unhandled error events.
 * send() returning false only means backpressure, not a failed delivery. */
export function sendIpc(channel: Channel, message: Serializable, done: (sent: boolean) => void = () => {}) {
  if (!channel.connected || !channel.send) return done(false);
  try {
    channel.send(message, (error) => done(!error));
  } catch {
    done(false);
  }
}

