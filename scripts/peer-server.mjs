// Local PeerJS signaling server for testing multiplayer without the public broker.
// npm run peer, then open the game with ?peer=localhost:9000 (or ?peer=<your-LAN-IP>:9000 on phones)
import http from 'node:http';
import express from 'express';
import { ExpressPeerServer } from 'peer';

const port = +process.env.PORT || 9000;
const app = express();
const server = http.createServer(app);
app.use('/', ExpressPeerServer(server, { path: '/', allow_discovery: false }));
server.listen(port, '0.0.0.0', () => console.log(`PeerJS server on http://0.0.0.0:${port}/`));
