import type { NextConfig } from 'next';

const API_URL = (process.env['API_URL'] ?? 'http://localhost:4000').replace(/\/$/, '');

const nextConfig: NextConfig = {
  transpilePackages: ['@twiggy/shared'],
  async rewrites() {
    return [
      { source: '/health', destination: `${API_URL}/health` },
      { source: '/mcp', destination: `${API_URL}/mcp` },
      { source: '/api/eval/:path*', destination: `${API_URL}/api/eval/:path*` },
      { source: '/api/auth/:path*', destination: `${API_URL}/api/auth/:path*` },
      { source: '/api/profile', destination: `${API_URL}/api/profile` },
      { source: '/api/restaurants', destination: `${API_URL}/api/restaurants` },
      { source: '/api/restaurants/:path*', destination: `${API_URL}/api/restaurants/:path*` },
      { source: '/api/cart', destination: `${API_URL}/api/cart` },
      { source: '/api/cart/:path*', destination: `${API_URL}/api/cart/:path*` },
      { source: '/api/orders', destination: `${API_URL}/api/orders` },
      { source: '/api/orders/:id', destination: `${API_URL}/api/orders/:id` },
      { source: '/api/orders/:id/cancel', destination: `${API_URL}/api/orders/:id/cancel` },
      { source: '/api/orders/:id/advance', destination: `${API_URL}/api/orders/:id/advance` },
      { source: '/api/orders/preview', destination: `${API_URL}/api/orders/preview` },
      { source: '/api/conversations', destination: `${API_URL}/api/conversations` },
      { source: '/api/conversations/:path*', destination: `${API_URL}/api/conversations/:path*` },
    ];
  },
};

export default nextConfig;
