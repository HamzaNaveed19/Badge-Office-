import type { MetadataRoute } from 'next';

/** Search engines may read the public pages. Run addresses, which cost model calls, and the API are off limits. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: ['/', '/try', '/for-judges', '/guide', '/how-it-works', '/integrate'], disallow: ['/api/', '/try?'] }],
  };
}
