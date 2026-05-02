import { CmsAuthProvider } from "./providers/CmsAuthProvider";

export const metadata = {
  title: "Hospitality CMS",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>
        <CmsAuthProvider>{children}</CmsAuthProvider>
      </body>
    </html>
  );
}
