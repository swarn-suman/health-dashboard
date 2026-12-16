"use client";

import type { ReactNode } from "react";
import { AuthProvider } from "../lib/auth-context";
import { PwaRegister } from "./PwaRegister";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <PwaRegister />
      {children}
    </AuthProvider>
  );
}
