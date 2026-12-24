import { InkvoiceLogo } from "@/components/InkvoiceLogo";
import { LanguageMenu } from "@/components/shared/LanguageMenu";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface AuthCardProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  /** Something quiet under the card, next to the language. */
  below?: React.ReactNode;
}

/**
 * The card every signed-out page uses, with the language under it: sign in,
 * the code step, forgot and reset password.
 */
export function AuthCard({ title, description, children, below }: AuthCardProps) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center">
          <div className="mb-4 flex justify-center">
            <InkvoiceLogo className="h-16" />
          </div>
          <CardTitle className="text-xl">{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {below}
        <LanguageMenu />
      </div>
    </div>
  );
}
