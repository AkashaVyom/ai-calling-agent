import { AccessToken, AgentDispatchClient, RoomServiceClient } from 'livekit-server-sdk';
import { config } from './config.js';

const TOKEN_TTL_SECONDS = 10 * 60;
const PARTICIPANT_KIND_AGENT = 4; // ParticipantInfo.Kind.AGENT

/** Everything the call engine needs from LiveKit. Tests use a pretend version of this. */
export interface Media {
  createRoom(roomName: string): Promise<void>;
  closeRoom(roomName: string): Promise<void>;
  /** Who is really in the room now. Null means LiveKit could not be asked. */
  listPeople(roomName: string): Promise<Array<{ identity: string; isAgent: boolean }> | null>;
  createToken(params: { roomName: string; identity: string; name: string }): Promise<{ token: string; serverUrl: string }>;
  removePerson(roomName: string, identity: string): Promise<void>;
  /** Takes the AI out of the room, if it is still there. */
  removeAgents(roomName: string): Promise<void>;
  sendAgent(roomName: string, metadata: Record<string, string>): Promise<void>;
}

function credentials() {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret } = config;
  if (!url || !apiKey || !apiSecret) {
    throw new Error('LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be set in server/.env.');
  }
  return { url, httpUrl: url.replace(/^ws/, 'http'), apiKey, apiSecret };
}

function rooms(): RoomServiceClient {
  const { httpUrl, apiKey, apiSecret } = credentials();
  return new RoomServiceClient(httpUrl, apiKey, apiSecret);
}

export const livekitMedia: Media = {
  async createRoom(roomName) {
    await rooms().createRoom({ name: roomName, emptyTimeout: 60, departureTimeout: 30, maxParticipants: 5 });
  },
  async closeRoom(roomName) {
    try {
      await rooms().deleteRoom(roomName);
    } catch {
      // The room may already be closed.
    }
  },
  async listPeople(roomName) {
    try {
      const people = await rooms().listParticipants(roomName);
      return people.map((p) => ({ identity: p.identity, isAgent: Number(p.kind) === PARTICIPANT_KIND_AGENT }));
    } catch (err) {
      // LiveKit answers "not found" once a room is closed: that is an empty room, not an outage.
      if (/not.?found|does not exist/i.test(`${(err as { code?: string }).code ?? ''} ${(err as Error).message}`)) return [];
      return null;
    }
  },
  async removePerson(roomName, identity) {
    try {
      await rooms().removeParticipant(roomName, identity);
    } catch {
      // They already left.
    }
  },
  async removeAgents(roomName) {
    try {
      const people = await rooms().listParticipants(roomName);
      for (const p of people) if (Number(p.kind) === PARTICIPANT_KIND_AGENT) await rooms().removeParticipant(roomName, p.identity);
    } catch {
      // The room or the AI is already gone.
    }
  },
  async createToken({ roomName, identity, name }) {
    const { url, apiKey, apiSecret } = credentials();
    const token = new AccessToken(apiKey, apiSecret, { identity, name, ttl: TOKEN_TTL_SECONDS });
    token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true });
    return { token: await token.toJwt(), serverUrl: url };
  },
  async sendAgent(roomName, metadata) {
    const { httpUrl, apiKey, apiSecret } = credentials();
    await new AgentDispatchClient(httpUrl, apiKey, apiSecret).createDispatch(roomName, config.AGENT_NAME, {
      metadata: JSON.stringify(metadata),
    });
  },
};
