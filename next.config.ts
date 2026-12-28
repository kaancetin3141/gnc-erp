import type { NextConfig } from "next";
import { CHAT_SERVICE_URL } from "./src/lib/chat-service-url";

const nextConfig: NextConfig = {
  output: "standalone",
  // pdfkit runtime'da fs ile AFM/font verisi okur — bundle'lanmamalı
  serverExternalPackages: ['pdfkit'],
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // Canlı bildirim bağlantısı (socket.io) → mini-services/chat-service
  async rewrites() {
    return [{ source: "/canli", destination: `${CHAT_SERVICE_URL}/canli` }];
  },
  allowedDevOrigins: [
    "https://preview-chat-a8272c7e-0fe5-478f-90b2-85f12319d1df.space-z.ai",
    "*.space-z.ai",
    "http://127.0.0.1",
    "http://127.0.0.1:3000",
    "http://localhost",
    "http://localhost:3000",
  ],
  // Turbopack yerine webpack kullan (daha az bellek)
  // --turbo flag yoksa webpack kullanılır
  experimental: {
    // Büyük dosyalar için memory optimize
    optimizePackageImports: ['lucide-react', 'recharts', '@radix-ui/react-icons'],
  },
  // Dev server memory optimizasyonu
  devIndicators: false,
};

export default nextConfig;
