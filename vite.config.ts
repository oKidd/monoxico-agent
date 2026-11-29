import { defineConfig } from 'vite'; import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
export default defineConfig({base:'./',plugins:[react()],clearScreen:false,server:{strictPort:true},envPrefix:['VITE_'],build:{rollupOptions:{input:{main:fileURLToPath(new URL('./index.html',import.meta.url)),mascot:fileURLToPath(new URL('./mascot.html',import.meta.url))}}}});