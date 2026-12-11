import type { Metadata } from "next";
import { LoginForm } from "@/components/watch/LoginForm";

export const metadata: Metadata = { title: "Sign in · Noticer Watch" };

export default function LoginPage() {
  return <LoginForm />;
}
