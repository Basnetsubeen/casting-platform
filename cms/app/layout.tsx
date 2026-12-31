import "./globals.css";
import "./console.css";
import "./operations.css";
import "./property.css";
import "./workflow.css";
import "./controls.css";
import { CmsAuthProvider } from "./providers/CmsAuthProvider";

export const metadata = {
  title: "Hotel controller",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <CmsAuthProvider>{children}</CmsAuthProvider>
      </body>
    </html>
  );
}
