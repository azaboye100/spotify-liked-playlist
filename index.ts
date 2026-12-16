import express from "express";
import SpotifyWebApi from "spotify-web-api-node";
import dotenv from "dotenv";
import { randomBytes } from "node:crypto";

dotenv.config();

// Spotify API configuration
const spotifyApi = new SpotifyWebApi({
  clientId: process.env.SPOTIFY_CLIENT_ID,
  clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
  redirectUri: process.env.SPOTIFY_REDIRECT_URI,
});

const app = express();

const scopes = [
  "user-library-read",
  "playlist-modify-private",
];

// Store authorization state temporarily
const pendingStates = new Set<string>();

// Normalize text for duplicate comparison
function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Generate unique song key using title and artists
function getSongKey(track: any): string {
  const title = normalizeText(track.name);

  const artists = track.artists
    .map((artist: any) => normalizeText(artist.name))
    .sort()
    .join("|");

  return `${title}|${artists}`;
}

// Spotify login route
app.get("/", (_, res) => {
  const state = randomBytes(16).toString("hex");

  pendingStates.add(state);

  const authUrl = spotifyApi.createAuthorizeURL(
    scopes,
    state
  );

  res.redirect(authUrl);
});

// Spotify callback
app.get("/callback", async (req, res) => {
  try {
    const code = req.query.code;
    const state = req.query.state;

    if (
      typeof state !== "string" ||
      !pendingStates.delete(state)
    ) {
      return res.status(400).send("Invalid authorization state.");
    }

    if (typeof code !== "string") {
      return res.status(400).send("Authorization code missing.");
    }

    // STEP 1: Authenticate
    const tokenData =
      await spotifyApi.authorizationCodeGrant(code);

    let accessToken = tokenData.body.access_token;
    let expiresAt =
      Date.now() + tokenData.body.expires_in * 1000;

    spotifyApi.setAccessToken(accessToken);
    spotifyApi.setRefreshToken(
      tokenData.body.refresh_token
    );

    console.log("Spotify authentication successful!");

    // Spotify API helper
    async function spotifyFetch(
      path: string,
      options: RequestInit = {}
    ): Promise<any> {
      // Refresh expired access tokens when necessary
      if (Date.now() >= expiresAt - 60000) {
        const refreshed =
          await spotifyApi.refreshAccessToken();

        accessToken = refreshed.body.access_token;
        expiresAt =
          Date.now() + refreshed.body.expires_in * 1000;
        spotifyApi.setAccessToken(accessToken);
      }

      const response = await fetch(
        `https://api.spotify.com/v1${path}`,
        {
          ...options,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            ...options.headers,
          },
        }
      );

      if (!response.ok) {
        throw new Error(
          `Spotify API error ${response.status}: ${
            await response.text()
          }`
        );
      }

      return response.json();
    }

    // STEP 2: Retrieve liked songs
    let offset = 0;

    const allTracks: string[] = [];

    // Store unique song title + artist combinations
    const seenSongs = new Set<string>();

    let duplicatesSkipped = 0;
    let invalidTracksSkipped = 0;
    let totalProcessed = 0;

    while (true) {
      const data = await spotifyFetch(
        `/me/tracks?limit=50&offset=${offset}`
      );

      const items = data.items;

      if (items.length === 0) break;

      for (const item of items) {
        totalProcessed++;

        const track = item.track;

        // Skip invalid or unavailable tracks
        if (
          !track ||
          typeof track.uri !== "string" ||
          !track.uri.startsWith("spotify:track:") ||
          !track.name ||
          !Array.isArray(track.artists) ||
          track.artists.length === 0
        ) {
          invalidTracksSkipped++;
          continue;
        }

        // Generate normalized song identity
        const songKey = getSongKey(track);

        // Skip duplicate songs
        if (seenSongs.has(songKey)) {
          duplicatesSkipped++;

          console.log(
            `Duplicate skipped: ${track.name} - ${
              track.artists
                .map((a: any) => a.name)
                .join(", ")
            }`
          );

          continue;
        }

        seenSongs.add(songKey);

        // Store unique track URI
        allTracks.push(track.uri);
      }

      console.log(
        `Processed: ${totalProcessed} | ` +
        `Unique: ${allTracks.length} | ` +
        `Duplicates: ${duplicatesSkipped}`
      );

      // Stop when there are no more pages
      if (!data.next) break;

      offset += items.length;
    }

    // No valid songs found
    if (allTracks.length === 0) {
      return res.send("No valid liked songs found.");
    }

    // STEP 3: Create playlists of 100 songs
    const SONGS_PER_PLAYLIST = 100;

    let playlistNumber = 1;

    const createdPlaylists: {
      name: string;
      url: string;
      count: number;
    }[] = [];

    for (
      let i = 0;
      i < allTracks.length;
      i += SONGS_PER_PLAYLIST
    ) {
      const batch = allTracks.slice(
        i,
        i + SONGS_PER_PLAYLIST
      );

      const playlistName =
        `Liked Songs Part ${playlistNumber}`;

      console.log(`Creating ${playlistName}...`);

      // Create private playlist
      const playlist = await spotifyFetch(
        "/me/playlists",
        {
          method: "POST",
          body: JSON.stringify({
            name: playlistName,
            description:
              `Unique liked songs ${i + 1} to ${
                i + batch.length
              }`,
            public: false,
          }),
        }
      );

      // Add songs to playlist
      await spotifyFetch(
        `/playlists/${playlist.id}/items`,
        {
          method: "POST",
          body: JSON.stringify({
            uris: batch,
          }),
        }
      );

      console.log(
        `Added ${batch.length} songs to ${playlistName}`
      );

      createdPlaylists.push({
        name: playlist.name,
        url: playlist.external_urls.spotify,
        count: batch.length,
      });

      playlistNumber++;
    }

    // STEP 4: Display results
    console.log("All playlists created successfully!");
    console.log(`Total processed: ${totalProcessed}`);
    console.log(`Unique songs: ${allTracks.length}`);
    console.log(`Duplicates skipped: ${duplicatesSkipped}`);
    console.log(`Invalid tracks: ${invalidTracksSkipped}`);
    console.log(`Playlists created: ${createdPlaylists.length}`);

    res.send(`
      <h1>Spotify Playlist Import Complete!</h1>

      <p>Total songs processed: ${totalProcessed}</p>
      <p>Unique songs added: ${allTracks.length}</p>
      <p>Duplicates skipped: ${duplicatesSkipped}</p>
      <p>Invalid tracks skipped: ${invalidTracksSkipped}</p>
      <p>Playlists created: ${createdPlaylists.length}</p>

      <h2>Your Playlists</h2>

      <ul>
        ${createdPlaylists.map(p => `
          <li>
            <a href="${p.url}" target="_blank">
              ${p.name} (${p.count} songs)
            </a>
          </li>
        `).join("")}
      </ul>
    `);

  } catch (error) {
    console.error("Spotify Error:", error);

    res.status(500).send(
      "Something went wrong. Check your terminal."
    );
  }
});

// Start Express server
app.listen(3000, "127.0.0.1", () => {
  console.log("Server running at http://127.0.0.1:3000");
});
