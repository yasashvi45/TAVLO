# TAVLO – Surplus Food Marketplace
LIVE:https://tavlo-d1b130alt-yasashvichowdaryvallepalli-5916s-projects.vercel.app/

**Rescue Food. Reduce Waste. Make Every Meal Matter.**

TAVLO is a full-stack surplus food marketplace that connects customers with local restaurants, bakeries, and food businesses offering surplus food at affordable prices. It helps reduce food waste by making surplus food discoverable, reservable, and available for convenient pickup.

## Overview

TAVLO provides a platform where businesses can list available surplus food and customers can explore nearby listings, reserve products, and collect their orders using a pickup verification system.

The platform includes separate experiences for customers, businesses, and administrators, with role-based access and dedicated dashboards.

## Key Features

### Customer
- Explore available surplus food listings.
- Discover nearby participating businesses.
- Browse food products, prices, and availability.
- Add products to cart and make reservations.
- Complete checkout with pay-at-pickup.
- Verify orders using pickup codes.
- Track reservations and order status.
- Earn and manage TAVLO Points.
- Receive notifications and access customer support.

### Business
- Dedicated business dashboard.
- Manage business profile and verification details.
- Create and manage food listings.
- Upload food images and configure prices.
- Manage inventory and product availability.
- Review incoming reservations.
- Verify customer pickups.
- Track business activity and notifications.

### Admin
- Dedicated administration dashboard.
- Manage customers and businesses.
- Review business verification requests.
- Monitor food listings and reservations.
- Manage platform operations.
- Access analytics and platform information.
- Handle support requests.

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | HTML, CSS, JavaScript (ES Modules) |
| Frontend Build Tool | Vite |
| Backend | Node.js, Express.js, TypeScript |
| Database | Neon PostgreSQL |
| API | REST API |
| Authentication | Session-based authentication, RBAC |
| Deployment | Vercel |
| File Storage | Vercel Blob |
| Maps | Google Maps integration |

## Architecture

TAVLO follows a client-server architecture.

- **Frontend:** A Vite-powered JavaScript application.
- **Backend:** Express API built with TypeScript.
- **Database:** PostgreSQL hosted on Neon.
- **Serverless deployment:** Express API exposed through a Vercel serverless function.
- **Storage:** Separate public and private storage configurations for food images and protected documents.

## Project Structure

```text
TAVLO/
├── api/
│   └── index.js
├── server/
│   ├── app.ts
│   └── vercelHandler.ts
├── src/
│   └── ...
├── public/
├── migrations/
├── server.ts
├── vercel.json
├── package.json
├── bun.lock
├── .env.example
└── README.md
```

*The structure above highlights the main project components; other folders and files are omitted for readability.*

## Getting Started

### Prerequisites

- Node.js
- npm
- PostgreSQL database
- Git

### 1. Clone the repository

```bash
git clone https://github.com/yasashvi45/TAVLO.git
cd TAVLO
```

### 2. Install dependencies

```bash
npm install
```

Use the package manager and lockfile configuration maintained by the project when installing dependencies.

### 3. Configure environment variables

Create a `.env` file using `.env.example` as a reference.

Configure the required variables:

```env
DATABASE_URL=
PICKUP_CODE_SECRET=
DEMO_SESSION_SECRET=
APP_URL=
```

Optional integrations:

```env
PUBLIC_BLOB_READ_WRITE_TOKEN=
PRIVATE_BLOB_READ_WRITE_TOKEN=
VITE_GOOGLE_MAPS_API_KEY=
```

Keep all credentials private. Never commit your `.env` file or expose server-side secrets in frontend code.

### 4. Run the development server

```bash
npm run dev
```

### 5. Build the project

```bash
npm run build
```

## Deployment

TAVLO is configured for deployment using Vercel.

Deployment involves:

1. Connecting the GitHub repository to Vercel.
2. Configuring the required environment variables.
3. Setting up the Neon PostgreSQL database connection.
4. Configuring public and private Blob storage when file uploads are required.
5. Deploying the application and testing frontend and API routes.

The project uses `vercel.json` for routing and serverless function configuration.

## Security

- Role-based access control for Customer, Business, and Admin.
- Protected API endpoints.
- Session-based authentication.
- CSRF protection.
- Demo-mode isolation.
- Separate public and private file storage configurations.
- Server-side validation and authorization.

## Project Status

TAVLO is an actively developed full-stack project. Deployment and end-to-end verification of all production integrations are ongoing.

## Vision

TAVLO aims to make surplus food more accessible while helping local food businesses reduce waste and recover value from unsold food.

**Less Waste. More Value. Better Communities.**
