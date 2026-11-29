import type { MetadataRoute } from 'next';

/** Search engines may read the public pages. Everything behind sign-in, and the API, is off limits. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: ['/', '/try', '/for-judges', '/guide', '/how-it-works', '/integrate'], disallow: ['/api/', '/try?', '/dashboard', '/workspaces', '/run', '/runs', '/registry', '/account', '/auth/'] }],
  };
}
