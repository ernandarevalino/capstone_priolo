import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  allowedDevOrigins: [
    'localhost:3000',
    '192.168.100.89:3000',
    '192.168.1.7:3000',
    '192.168.100.89',
    '192.168.1.7',
    '172.16.0.2:3000',
    '172.16.0.2',
    '192.168.1.11:3000',
    '192.168.1.11',
    '192.168.1.10:3000',
    '192.168.1.10'
  ]
};

export default nextConfig;