import { describe, expect, it, vi } from "vitest";
import {
  avatarCidFromProfile,
  createAvatarCache,
  findAvatarUrl,
} from "../src/login/accountAvatar.js";
import { jsonResponse } from "./helpers.js";

const DID = "did:plc:avatarowner000000000000";
const PDS = "https://pds.example.test";
const AVATAR_CID = "bafkreiavatar";

/**
 * Identity services whose fetch answers the PLC directory and the PDS.
 * @param {{profile?: object|null, pdsDown?: boolean}} [options] - the profile record
 *   the PDS holds (null: none), or a PDS that cannot be reached
 * @returns {import('../src/login/accountServerDiscovery.js').DiscoveryServices}
 */
function fakeServices({ profile = null, pdsDown = false } = {}) {
  const fetchImpl = vi.fn(async (url) => {
    if (url === `https://plc.example.test/${DID}`)
      return jsonResponse({
        id: DID,
        service: [
          {
            id: "#atproto_pds",
            type: "AtprotoPersonalDataServer",
            serviceEndpoint: `${PDS}/`,
          },
        ],
      });
    if (pdsDown) throw new TypeError("Failed to fetch");
    if (url.startsWith(`${PDS}/xrpc/com.atproto.repo.getRecord?`))
      return profile
        ? jsonResponse(profile)
        : jsonResponse({ error: "RecordNotFound" }, 400);
    return jsonResponse({ error: "nf" }, 404);
  });
  return {
    fetchImpl,
    resolverBases: ["https://resolver.example.test"],
    plcBase: "https://plc.example.test",
  };
}

const profileWithAvatar = {
  value: {
    $type: "app.bsky.actor.profile",
    avatar: {
      $type: "blob",
      ref: { $link: AVATAR_CID },
      mimeType: "image/png",
    },
  },
};

describe("accountAvatar (#3)", () => {
  it("reads the avatar's CID from a profile record", () => {
    expect(avatarCidFromProfile(profileWithAvatar)).toBe(AVATAR_CID);
    expect(avatarCidFromProfile({ value: {} })).toBeNull();
    expect(avatarCidFromProfile(null)).toBeNull();
    expect(
      avatarCidFromProfile({ value: { avatar: { ref: { $link: 42 } } } }),
    ).toBeNull();
  });

  it("points at the avatar file on the account's own PDS", async () => {
    const services = fakeServices({ profile: profileWithAvatar });
    await expect(findAvatarUrl(services, DID)).resolves.toBe(
      `${PDS}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(DID)}&cid=${AVATAR_CID}`,
    );
    expect(services.fetchImpl).toHaveBeenCalledWith(
      `${PDS}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(DID)}&collection=app.bsky.actor.profile&rkey=self`,
      expect.anything(),
    );
  });

  it("finds no avatar without a profile record, an avatar, or a reachable PDS", async () => {
    await expect(findAvatarUrl(fakeServices(), DID)).resolves.toBeNull();
    await expect(
      findAvatarUrl(fakeServices({ profile: { value: {} } }), DID),
    ).resolves.toBeNull();
    await expect(
      findAvatarUrl(
        fakeServices({ profile: profileWithAvatar, pdsDown: true }),
        DID,
      ),
    ).resolves.toBeNull();
  });

  it("looks each account up once and reports a found avatar", async () => {
    const services = fakeServices({ profile: profileWithAvatar });
    const onFound = vi.fn();
    const avatars = createAvatarCache({ services, onFound });
    expect(avatars.avatarFor(DID)).toBeNull(); // the lookup starts
    expect(avatars.avatarFor(DID)).toBeNull(); // still running: no second lookup
    await vi.waitFor(() => expect(onFound).toHaveBeenCalledOnce());
    expect(avatars.avatarFor(DID)).toContain(AVATAR_CID);
    expect(avatars.avatarFor(null)).toBeNull();
    const plcLookups = services.fetchImpl.mock.calls.filter(([url]) =>
      url.startsWith("https://plc.example.test/"),
    );
    expect(plcLookups).toHaveLength(1);
  });

  it("does not report an account without an avatar", async () => {
    const onFound = vi.fn();
    const avatars = createAvatarCache({ services: fakeServices(), onFound });
    avatars.avatarFor(DID);
    await vi.waitFor(() => expect(avatars.avatarFor(DID)).toBeNull());
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    expect(onFound).not.toHaveBeenCalled();
  });

  it("refuses a missing onFound", () => {
    expect(() => createAvatarCache({ services: fakeServices() })).toThrow(
      TypeError,
    );
  });
});
