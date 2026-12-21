import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

const isDashboard = createRouteMatcher(["/dashboard(.*)"]);

export default clerkMiddleware(async (auth, request) => {
  if (isDashboard(request)) await auth.protect();
}, { signInUrl: "/sign-in" });

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.png$).*)", // Match all except static assets
    "/dashboard/:path*", // Protect all dashboard routes
  ],
};
