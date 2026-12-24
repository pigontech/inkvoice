import { useNavigate } from "react-router-dom";
import { whenSafe } from "@/hooks/use-unsaved-changes";
import { useAuthStore } from "@/stores/auth.store";

/** Log out: once the form on the page is saved or given up, and then to the sign-in page. */
export function useSignOut(): () => void {
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();
  return () =>
    whenSafe(async () => {
      await logout();
      navigate("/login");
    });
}
