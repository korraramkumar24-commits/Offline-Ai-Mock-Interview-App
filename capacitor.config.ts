import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.talkready.app',
  appName: 'TalkReady',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
