# FlatBuddy High-Level Design (HLD) Architecture & Data Flow

This document details the system design, component boundaries, and data transformations for the **FlatBuddy** co-living discovery and flatmate-matching platform.

---

## A. HLD Architecture Diagram

This diagram displays the flow of data through the platform, organized from the client-side user interface, down through security routing, in-memory business logic services, and into relational databases, real-time socket clusters, and external SaaS services.

```mermaid
graph TD
    %% Tiers & Boundaries
    subgraph ClientTier ["1. CLIENT TIER (Browser Layer)"]
        User([User / Browser]) <-->|HTTP UI Events & Interactions| ReactSPA[React SPA Frontend - Vite + TS]
        ReactSPA <-->|Hold JWT in Memory| AuthMemory[(AuthContext In-Memory Token)]
        ReactSPA <-->|WebSocket Bidirectional Channel| SocketClient[Socket.IO Client]
    end

    subgraph SecurityTier ["2. APPLICATION GATEWAY & SECURITY TIER (Express.js)"]
        ReactSPA <-->|HTTPS REST Requests + JWT Bearer| ExpressGateway[Express.js Server Gateway]
        ExpressGateway --> Middlewares{Middleware Chain}
        
        Middlewares -->|Verify JWT signatures & expiry| ProtectMW[auth.ts requireAuth]
        Middlewares -->|Enforce Tenant / Landlord / Admin permissions| RoleMW[auth.ts requireRole]
        Middlewares -->|Enforce Landlord Verification Status| LandlordGuardMW[auth.ts requireVerifiedLandlord]
        Middlewares -->|Mitigate DDoS & brute force| RateLimitMW[rate-limit.ts Rate Limiter]
        Middlewares -->|Parse & sign refresh cookies| CookieMW[cookies.ts Cookie Parser]
        Middlewares -->|Validate request body schemas| ZodMW[Zod Schemas Validation]
        Middlewares -->|OAuth 2.0 State & Handshake| GooglePassport[passport/google.ts]
    end

    subgraph ServiceTier ["3. BUSINESS SERVICE TIER (In-Memory Processing & Real-Time)"]
        Middlewares -->|Parse multipart image payloads| MulterRAM[uploads.ts / Multer Memory]
        
        ProtectMW & ZodMW --> MatchEngine[compatibility.ts - Multi-Factor Match Engine]
        ProtectMW & ZodMW --> NotificationAggregator[notification.controller.ts - Feed Synthesizer]
        ProtectMW & ZodMW --> ProfileCompletionEngine[profile-completion.ts Engine]
        ProtectMW & ZodMW --> SubscriptionGatekeeper[subscriptions.ts Entitlements Gate]
        
        SocketClient <-->|WSS Auth Handshake & Room Broadcast| SocketIOEngine[socket.ts - Socket.IO Server]
        SocketIOEngine <-->|Join/Leave user & chat rooms| RoomManager[Room Manager user:id / chat:id]
    end

    subgraph DataPlane ["4. DATA & CLOUD SERVICES PLANE (Databases & External APIs)"]
        %% Relational Storage
        MatchEngine & NotificationAggregator & ProfileCompletionEngine -->|Transactional Queries| PrismaClient[prisma.ts / prisma-retry.ts]
        PrismaClient <-->|Read / Write Relational Data| PostgresDB[(Neon PostgreSQL Database)]
        
        %% Real-Time Persistence
        SocketIOEngine <-->|Persist Chat Messages & Update Timestamps| PrismaClient
        
        %% External Cloud Media
        MulterRAM -->|Stream property photos| CloudinaryBucket((Cloudinary Media CDN))
        
        %% External Identity Provider
        GooglePassport <-->|OAuth 2.0 Verification| GoogleOAuthAPI[Google Identity Services]
        
        %% External Payment Gateway
        SubscriptionGatekeeper & ExpressGateway <-->|Checkout Sessions & Portal| StripeAPI[Stripe Billing Engine]
        StripeAPI -->|Webhook Events| WebhookHandler[billing.controller.ts Webhook Handler]
        WebhookHandler -->|Upsert Subscriptions| PrismaClient
        
        %% External Email Gateway
        ExpressGateway -->|Send Verification & Magic Links| EmailGateway[email.ts - Brevo / SMTP]
    end

    %% Data Flow Indicators
    PrismaClient -->|Return Hydrated Records| ExpressGateway
    CloudinaryBucket -->|Return Secure Image URLs| ExpressGateway
    ExpressGateway -->|Return JSON Responses| ReactSPA
    SocketIOEngine -->|Push Realtime Events| SocketClient
```

---

## B. End-to-End Data Flows

The platform operates six primary transaction flows, detailing specific data transformations, validation pipelines, and communication pathways:

---

### 1. User Authentication & Session Refresh Flow

```
[User Browser]
      │
      │ 1. POST /api/auth/login (email, password)
      ▼
[Express Gateway: app.ts]
      │
      │ 2. Zod validation (loginSchema)
      ▼
[Auth Controller: auth.controller.ts]
      │
      │ 3. Fetch User & passwordHash via Prisma
      ▼
[PostgreSQL DB]
      │
      │ 4. Verify password with bcrypt.compare()
      ▼
[Auth Controller]
      │ 5. Generate short-lived Access Token (15m JWT)
      │ 6. Generate long-lived Refresh Token (30d) & hash with SHA-256
      │ 7. Save hashed Refresh Token in DB (RefreshToken table)
      │ 8. Attach HttpOnly SameSite=None secure cookie
      │
      │ 9. Return JSON { accessToken, user }
      ▼
[React Client (AuthContext)]
      │ 10. Stores accessToken in JavaScript memory
      │
      │ ── When Access Token expires (401 Unauthorized) ──
      │ 11. POST /api/auth/refresh (Cookie sent automatically)
      ▼
[Auth Controller]
      │ 12. Validate & rotate Refresh Token in DB
      │ 13. Issue new Access Token + rotated Refresh Cookie
      ▼
[React Client] (Seamlessly retries original request)
```

1. **Submission**: The user enters credentials on the [LoginPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/login-page.tsx) or clicks "Continue with Google".
2. **Gateway Processing**: The request hits [auth.routes.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/routes/auth.routes.ts) and is sanitized by [auth.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/auth.controller.ts) using Zod schemas.
3. **Credential Matching**:
   - **Local Auth**: User record is fetched from PostgreSQL; `bcrypt.compare()` validates the password hash.
   - **Google OAuth**: Handled via [passport/google.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/passport/google.ts); user identity is matched or registered using `googleId`.
4. **Token Issuance**:
   - **Access Token**: Short-lived JWT (15-min TTL) signed by [jwt.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/jwt.ts).
   - **Refresh Token**: Cryptographically secure token (30-day TTL), hashed with SHA-256 and persisted to the `RefreshToken` table in PostgreSQL.
5. **Client Session Initialization**: The server returns the Access Token in the JSON body and sets the Refresh Token as an `HttpOnly`, `Secure`, `SameSite=None` cookie via [cookies.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/cookies.ts).
6. **Token Refresh Interceptor**: The frontend [auth-context.tsx](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/context/auth-context.tsx) holds the Access Token in memory. On receiving a `401 Unauthorized` on any API call, the [api.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/lib/api.ts) interceptor automatically calls `/api/auth/refresh`, rotates the token in the database, updates client memory, and re-executes the original request without user interruption.

---

### 2. Multi-Factor Compatibility Matching Flow

```
[Tenant Browser]
      │
      │ 1. GET /api/matches?minCompatibility=75&occupation=WORKING_PROFESSIONAL
      ▼
[Express Gateway & Middleware]
      │ 2. requireAuth validates Bearer JWT
      ▼
[Match Controller: match.controller.ts]
      │ 3. Fetch current user's Profile & Preference
      │ 4. Check subscription tier via subscriptions.ts
      │
      ├── If premium filters used without TENANT_PRO ──► Return 403 Forbidden
      │
      │ 5. Query candidate tenants in same targetCityId (verified & not suspended)
      ▼
[PostgreSQL DB]
      │
      │ 6. Stream candidate records to Compatibility Engine
      ▼
[Compatibility Engine: compatibility.ts]
      │ 7. Calculate deterministic compatibility score (0-100 pts)
      │ 8. If TENANT_PRO: generate match insight strings
      │ 9. Apply memory filters (minCompatibility, interests) & sort DESC
      ▼
[Match Controller]
      │ 10. Return ranked match objects with score badges
      ▼
[React Client: MatchesPage.tsx] (Renders partner cards with compatibility tags)
```

1. **Request Initiation**: An authenticated tenant accesses the [MatchesPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/matches-page.tsx).
2. **Access Control**: [requireAuth](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/middleware/auth.ts) validates the user session; [subscriptions.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/subscriptions.ts) determines whether the user possesses `TENANT_PRO` status.
3. **Gating Checks**: If advanced filters (such as `minCompatibility`, `occupation`, or `interest` filters) are passed by a non-pro user, the controller rejects the request with `403 Forbidden`.
4. **Candidate Retrieval**: [match.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/match.controller.ts) queries up to 24 un-suspended, email-verified tenants sharing the requester's `targetCityId`.
5. **Compatibility Calculation**: [compatibility.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/utils/compatibility.ts) calculates a composite compatibility score based on 7 factors:
   - **Target City Match**: $+20$ points
   - **Budget Range Overlap**: $+25$ points
   - **Preferred Area Match**: $+10$ points
   - **Food Preference Alignment**: $+10$ points
   - **Smoking Habit Alignment**: $+10$ points
   - **Drinking Habit Alignment**: $+10$ points
   - **Shared Interests**: Up to $+15$ points ($+5$ per common interest)
6. **Insight Generation**: If the requester is `TENANT_PRO`, the engine generates up to 3 qualitative insights (e.g., *"Budget ranges overlap"*, *"Move-in timing is closely aligned"*).
7. **Hydration & Render**: Filtered, ranked matches are returned as JSON and rendered with compatibility percentage indicators.

---

### 3. Real-Time Chat & Messaging Data Flow

```
[Alice (Sender)]                                       [Bob (Receiver)]
      │                                                       │
      │ 1. WSS Connect + JWT                                  │ 1. WSS Connect + JWT
      ▼                                                       ▼
[Socket.IO Server: socket.ts]                          [Socket.IO Server: socket.ts]
      │ Authenticates & joins room "user:alice_id"            │ Authenticates & joins room "user:bob_id"
      │ Alice joins room "chat:c_101"                         │ Bob joins room "chat:c_101"
      │                                                       │
      │ 2. POST /api/chats/c_101/messages { body: "Hey!" }    │
      ▼                                                       │
[Chat Controller: chat.controller.ts]                         │
      │                                                       │
      │ 3. Verify Alice is a participant in c_101             │
      │ 4. Prisma writes new Message record to DB             │
      │ 5. Prisma touches Chat.updatedAt                      │
      ▼                                                       │
[PostgreSQL DB]                                               │
      │                                                       │
      │ 6. io.to("chat:c_101").emit("chat:message:new", msg)  │
      ▼                                                       ▼
[Alice's Client UI] ◄─────────────────────────────────── [Bob's Client UI]
  (Appends message immediately)                            (Plays sound & updates thread)
      │
      │ 7. io.to("user:bob_id").emit("chat:list:refresh")
      ▼
[Bob's Notification & Chat List] (Bumps thread to top with unread badge)
```

1. **Socket Handshake**: On mounting, [socket-context.tsx](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/context/socket-context.tsx) opens a secure WebSocket connection to [socket.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/socket.ts) transmitting the in-memory Access Token.
2. **Room Assignment**: The server verifies the token signature, binds the socket to `user:<userId>`, and adds the user to specific `chat:<chatId>` rooms upon emitting `chat:join`.
3. **Message Transmission**: When Alice sends a message in [InboxPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/inbox-page.tsx), an HTTP `POST /api/chats/:chatId/messages` is dispatched to [chat.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/chat.controller.ts).
4. **Relational Persistence**: The controller verifies Alice's membership in `ChatParticipant`, inserts the `Message` record, and updates the `Chat.updatedAt` timestamp in PostgreSQL.
5. **Real-Time Broadcast**: The server calls `io.to("chat:<chatId>").emit("chat:message:new", message)` to broadcast the payload to all room occupants.
6. **Unread & Inbox Updates**: A targeted event `io.to("user:<receiverId>").emit("chat:list:refresh")` is dispatched to update Bob's inbox list and badge counters.

---

### 4. Collaborative Group Planning & Shortlisting Flow

```
[Group Leader (Tenant A)]                              [Invitee (Tenant B)]
      │                                                       │
      │ 1. POST /api/groups { name, cityId }                  │
      ▼                                                       │
[Group Controller: group.controller.ts]                       │
      │ 2. Create Group & GroupMember (isLeader=true)         │
      │                                                       │
      │ 3. POST /api/groups/:id/members { inviteeUserId }     │
      ▼                                                       │
[Group Controller]                                            │
      │ 4. Insert GroupInvitation (status: PENDING)           │
      │ 5. Create UserNotification for Tenant B               │
      │ 6. Emit realtime event to "user:tenant_b"             │
      ▼                                                       ▼
[PostgreSQL DB] ─────────────────────────────────────────► [Tenant B UI: /groups]
                                                              │
                                                              │ 7. POST /api/groups/invitations/:id/respond
                                                              │    { action: "ACCEPT" }
                                                              ▼
                                                        [Group Controller]
                                                              │ 8. Update Invitation -> ACCEPTED
                                                              │ 9. Insert GroupMember record
                                                              │
                                                              │ 10. POST /api/groups/:id/shortlists
                                                              │     { propertyId, note }
                                                              ▼
                                                        [Group Controller]
                                                              │ 11. Insert GroupShortlistedProperty
                                                              │ 12. Broadcast UserNotification to members
                                                              ▼
                                                        [Shared Group Workspace]
```

1. **Group Creation**: A tenant creates a flat-hunting circle via [group.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/group.controller.ts). The user is saved as the group leader (`isLeader = true`).
2. **Member Invitation**: The leader invites connected partners. A `GroupInvitation` row is written with `PENDING` status, and a `UserNotification` is written to DB.
3. **Invitation Acceptance**: Tenant B views the pending invite on [GroupsPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/groups-page.tsx) and accepts. The system updates the invitation status to `ACCEPTED` and inserts a `GroupMember` row within a Prisma transaction.
4. **Collaborative Shortlisting**: Any member can add properties to the group shortlist via `POST /api/groups/:id/shortlists` with shared notes (e.g. *"Spacious balcony, 10 min from metro"*).
5. **Synchronized State**: All group members viewing [GroupDetailPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/group-detail-page.tsx) receive the updated shortlisted properties and notes.

---

### 5. Landlord Verification, Property Listing & Visit Request Flow

```
[Landlord Browser]              [Admin Browser]                 [Tenant Browser]
       │                               │                               │
       │ 1. POST /api/profile/         │                               │
       │    verification               │                               │
       ▼                               │                               │
[Express: profile.controller]          │                               │
       │ (Status -> PENDING)           │                               │
       ▼                               │                               │
 [PostgreSQL] ───────────────────► [Admin UI]                          │
                                       │ 2. PATCH /api/admin/users/    │
                                       │    :id/verification (APPROVED)│
                                       ▼                               │
                                [Admin Controller]                     │
                                       │ (Status -> APPROVED)          │
       ┌───────────────────────────────┘                               │
       │                                                               │
       │ 3. POST /api/uploads/image (Multipart Form)                   │
       ▼                                                               │
[Multer Memory RAM] ──► [Cloudinary CDN] (Returns image URL)           │
       │                                                               │
       │ 4. POST /api/properties (title, rent, deposit, images)        │
       ▼                                                               │
[Property Controller: property.controller.ts]                          │
       │ 5. Validates requireVerifiedLandlord                          │
       │ 6. Writes Property + PropertyImage rows                       │
       ▼                                                               │
 [PostgreSQL] ───────────────────────────────────────────────────► [Tenant UI]
                                                                       │ 7. POST /api/visits
                                                                       │    { propertyId, date, note }
                                                                       ▼
                                                                [Visit Controller]
                                                                       │ 8. Writes VisitRequest (PENDING)
                                                                       ▼
 [Landlord UI] ◄───────────────────────────────────────────────── [PostgreSQL]
       │
       │ 9. PATCH /api/visits/:id { status: "APPROVED", landlordMessage }
       ▼
[Visit Controller: visit.controller.ts]
       │ 10. Updates VisitRequest -> APPROVED
       │ 11. Generates synthesized notification for Tenant
       ▼
 [Tenant UI] (Receives approval notification & confirmation)
```

1. **Landlord Verification Submission**: The landlord uploads government/ownership proof documents via [profile.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/profile.controller.ts). Status is set to `PENDING`.
2. **Admin Review**: Platform administrators review the submission on the [AdminPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/admin-page.tsx) and approve it via [admin.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/admin.controller.ts).
3. **Image Upload Pipeline**: The landlord uploads property photos via [upload.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/upload.controller.ts). Files are streamed to [Cloudinary](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/cloudinary.ts) CDN, returning secure URLs.
4. **Listing Creation**: The landlord submits the property payload to [property.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/property.controller.ts). The middleware confirms `landlordVerificationStatus === APPROVED`, validates bed counts and dates, and creates `Property` and `PropertyImage` records.
5. **Visit Scheduling**: A tenant visits [PropertyDetailPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/property-detail-page.tsx) and submits a `VisitRequest`.
6. **Landlord Approval**: The landlord receives the request on [LandlordPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/landlord-page.tsx) and approves or declines it with a custom message via [visit.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/visit.controller.ts).

---

### 6. Stripe Monetization & Webhook Synchronization Flow

```
[User Browser]
      │
      │ 1. POST /api/billing/checkout-session { plan: "TENANT_PRO" }
      ▼
[Billing Controller: billing.controller.ts]
      │ 2. Validate role compatibility (Tenant -> TENANT_PRO, Landlord -> LANDLORD_PRO)
      │ 3. Call stripe.checkout.sessions.create() with client_reference_id & metadata
      ▼
[Stripe API Gateway]
      │ 4. Returns Stripe Hosted Checkout URL
      ▼
[React Client]
      │ 5. Redirects User to Stripe Hosted Payment Page
      ▼
[Stripe Checkout Page] ── (User completes payment) ──► [Redirects to /billing/success]
      │
      │ ── Asynchronous Server-to-Server Webhook ──
      │ 6. POST /api/billing/webhook (Raw JSON Payload + Stripe-Signature Header)
      ▼
[Express Raw Webhook Handler: app.ts & billing.controller.ts]
      │ 7. stripe.webhooks.constructEvent() verifies HMAC signature
      │ 8. Inspects event.type:
      │    - "checkout.session.completed"
      │    - "customer.subscription.created" | "customer.subscription.updated"
      │    - "customer.subscription.deleted"
      ▼
[Billing Controller]
      │ 9. Upsert Subscription table with status, periodEnd, stripeSubscriptionId
      ▼
[PostgreSQL DB (Subscription Table)]
      │
      │ 10. Subsequent GET /api/auth/me returns updated subscription state
      ▼
[React Client] (Unlocks premium features & filters across the application)
```

1. **Checkout Initialization**: User selects a plan on [PricingPage](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/pages/pricing-page.tsx). [billing.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/billing.controller.ts) verifies role compatibility (Tenants cannot buy `LANDLORD_PRO` and vice-versa; Admins cannot purchase plans).
2. **Session Creation**: [stripe.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/stripe.ts) generates a Stripe Checkout session embedded with `client_reference_id = userId` and metadata.
3. **User Payment**: The browser redirects to Stripe's hosted checkout. Upon card approval, Stripe redirects the browser to `/billing/success`.
4. **Asynchronous Webhook Ingestion**: In the background, Stripe sends a cryptographically signed webhook to `/api/billing/webhook`.
5. **Signature Verification**: [app.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/app.ts) uses `express.raw({ type: "application/json" })` so [billing.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/billing.controller.ts) can verify the payload against `STRIPE_WEBHOOK_SECRET`.
6. **State Synchronization**: The controller upserts the `Subscription` table in PostgreSQL with `stripeCustomerId`, `stripeSubscriptionId`, `currentPeriodEnd`, and `SubscriptionStatus.ACTIVE`.
7. **Feature Entitlements**: Immediate access to `TENANT_PRO` (priority ranking, unlimited match filters, match insights) or `LANDLORD_PRO` (featured listing badges, priority lead handling) is reflected across the entire platform.

---

## C. System Boundary & Service Matrix

| Component / Layer | Technology | Primary File References | Core Responsibility |
| :--- | :--- | :--- | :--- |
| **Client UI & State** | React 18, Vite, TypeScript | [App.tsx](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/App.tsx), [auth-context.tsx](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/context/auth-context.tsx), [socket-context.tsx](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/client/src/context/socket-context.tsx) | SPA routing, in-memory token state, WebSocket lifecycle, responsive UI. |
| **API Gateway** | Express.js, Node.js ESM | [app.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/app.ts), [server/src/routes/*](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/routes/) | Middleware chain, CORS policy, security headers, route dispatching. |
| **Security & RBAC** | JWT, Bcrypt, Zod, Passport | [auth.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/middleware/auth.ts), [jwt.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/jwt.ts), [cookies.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/cookies.ts), [passport/google.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/passport/google.ts) | Bearer token authentication, rotated refresh cookies, OAuth 2.0, role guards. |
| **Matching Engine** | In-Memory Algorithm | [compatibility.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/utils/compatibility.ts), [match.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/match.controller.ts) | 7-factor compatibility scoring, Pro insight generation, candidate ranking. |
| **Realtime Engine** | Socket.IO | [socket.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/socket.ts), [chat.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/chat.controller.ts) | Token-authenticated WebSockets, user/chat room multiplexing, message broadcast. |
| **Database & ORM** | PostgreSQL, Prisma ORM | [schema.prisma](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/prisma/schema.prisma), [prisma.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/prisma.ts), [prisma-retry.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/prisma-retry.ts) | Relational persistence, connection pooling, transient disconnect retry logic. |
| **Media & Storage** | Cloudinary API, Multer | [cloudinary.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/cloudinary.ts), [uploads.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/uploads.ts), [upload.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/upload.controller.ts) | Multipart image upload streaming, CDN hosting, image transformation. |
| **Billing & Payments** | Stripe API & Webhooks | [stripe.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/stripe.ts), [billing.controller.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/controllers/billing.controller.ts), [subscriptions.ts](file:///home/yash/Desktop/Flatbuddy/FlatBuddy/server/src/lib/subscriptions.ts) | Checkout sessions, billing portal sessions, raw webhook verification & sync. |
