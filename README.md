# RouteStock

A full-stack logistics operations starter with tenant isolation, role-based access, shipment management, dispatch, fleet records, delivery events, public tracking, analytics and a live operations map.

## Requirements
- Node.js 20+
- MongoDB running locally or a MongoDB Atlas connection string

## Start
```bash
cp server/.env.example server/.env
# Edit server/.env and set MONGODB_URI and JWT_SECRET (32+ characters)
npm install
npm run dev
```
Open http://localhost:5173. The API runs at http://localhost:4000.

On a fresh database choose **Set up first workspace**. This creates the first company and administrator. It is a one-time bootstrap.

## Demo flow
1. Sign in as the first administrator.
2. Add drivers and vehicles in Fleet.
3. Create a shipment, then assign an available driver and vehicle in Dispatch.
4. Use the driver demo panel to advance shipment status.
5. Copy the tracking number and open `/track` to test public tracking.

## Important configuration
See `server/.env.example`. Email and Cloudinary delivery-proof storage are optional integrations; the app clearly reports when they are not configured. Location updates can be posted by an authenticated driver. The map uses OpenStreetMap tiles; routing uses OSRM with a clearly labelled straight-line fallback.

## Security and scope
- API derives tenant and role from the authenticated user, never from browser-supplied company IDs.
- Passwords are bcrypt-hashed; access tokens are HTTP-only cookies.
- Public tracking returns a deliberately limited timeline and no private addresses or driver GPS.
- This is a functional MVP foundation, not a certified production logistics platform. Before production, add rate limiting, CSRF protection appropriate to your deployment, monitoring, backups, formal privacy review, stronger refresh-token rotation/session revocation, and integration credentials.
