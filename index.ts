import express from "express";
import SpotifyWebApi from "spotify-web-api-node";
import dotenv from "dotenv";

dotenv.config();

console.log("CLIENT ID:", process.env.SPOTIFY_CLIENT_ID);
console.log("REDIRECT URI:", process.env.SPOTIFY_REDIRECT_URI);

const spotifyApi = new SpotifyWebApi({
  clientId: process.env.SPOTIFY_CLIENT_ID,
  clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
  redirectUri: process.env.SPOTIFY_REDIRECT_URI,
});

const app = express();

const scopes = [
  "user-library-read",
  "playlist-modify-private",
  "playlist-modify-public",
];

app.get("/", (_, res) => {
  res.redirect(
    spotifyApi.createAuthorizeURL(scopes, "state123")
  );
});

app.get("/callback", async (req, res) => {
  try {
    const code = req.query.code;

    if (typeof code !== "string") {
      return res.status(400).send("Authorization code missing");
    }

    // Step 1: Exchange authorization code for access token
    const tokenData = await spotifyApi.authorizationCodeGrant(code);

    const accessToken = tokenData.body.access_token;

    spotifyApi.setAccessToken(accessToken);

    console.log("Spotify authentication successful!");

    // Helper for calling Spotify's current Web API
    async function spotifyFetch(path: string, options: RequestInit = {}) {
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
          `Spotify API error ${response.status}: ${await response.text()}`
        );
      }

      return response.json();
    }

    // Step 2: Retrieve all liked songs
    let offset = 0;
    const allTracks: string[] = [];

    // Stores every unique Spotify track URI
const seenTracks = new Set<string>();

let duplicatesSkipped = 0;

    while (true) {
      const data = await spotifyFetch(
        `/me/tracks?limit=50&offset=${offset}`
      );

      const items = data.items;

      if (items.length === 0) break;

     for (const item of items) {
  const trackUri = item.track?.uri;

  // Skip tracks without valid Spotify URIs
  if (
    typeof trackUri !== "string" ||
    !trackUri.startsWith("spotify:track:")
  ) {
    continue;
  }

  // Check whether the track was already encountered
  if (seenTracks.has(trackUri)) {
    duplicatesSkipped++;
    console.log(`Duplicate skipped: ${item.track.name}`);
    continue;
  }

  // Record the track so it cannot be added again
  seenTracks.add(trackUri);

  // Add only unique tracks
  allTracks.push(trackUri);
}

      console.log(`Retrieved ${allTracks.length} songs`);

      if (!data.next) break;

      offset += 50;
    }

    if (allTracks.length === 0) {
      return res.send("No liked songs found.");
    }

    // Step 3: Create a new playlist for every 100 songs
const SONGS_PER_PLAYLIST = 100;

let playlistNumber = 1;
const createdPlaylists = [];

for (
  let i = 0;
  i < allTracks.length;
  i += SONGS_PER_PLAYLIST
) {
  // Get the next 100 songs
  const batch = allTracks.slice(
    i,
    i + SONGS_PER_PLAYLIST
  );

  // Create playlist name
  const playlistName = `Liked Songs Part ${playlistNumber}`;

  console.log(`Creating ${playlistName}...`);

  // Create a new private playlist
  const playlist = await spotifyFetch("/me/playlists", {
    method: "POST",
    body: JSON.stringify({
      name: playlistName,
      description: `Liked songs ${i + 1} to ${i + batch.length}`,
      public: false,
    }),
  });

  console.log(`Created: ${playlist.name}`);

  // Add the 100 songs to this playlist
  await spotifyFetch(`/playlists/${playlist.id}/items`, {
    method: "POST",
    body: JSON.stringify({
      uris: batch,
    }),
  });

  console.log(
    `Added ${batch.length} songs to ${playlistName}`
  );

  // Store playlist information
  createdPlaylists.push({
    name: playlist.name,
    url: playlist.external_urls.spotify,
    count: batch.length,
  });

  playlistNumber++;
}

    // Step 5: Display success message
   console.log("All playlists created successfully!");
console.log(`Unique songs: ${allTracks.length}`);
console.log(`Duplicates skipped: ${duplicatesSkipped}`);
console.log(`Playlists created: ${createdPlaylists.length}`);
res.send(`
  <h1>Spotify Playlist Import Complete!</h1>

  <p>Unique songs added: ${allTracks.length}</p>
  <p>Duplicates skipped: ${duplicatesSkipped}</p>
  <p>Playlists created: ${createdPlaylists.length}</p>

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
app.listen(3000, () => {
  console.log("http://127.0.0.1:3000");
});

