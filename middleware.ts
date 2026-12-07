import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

// `/privacy` is public on purpose: Google's reviewers must be able to fetch it
// without an account before the OAuth app can leave Testing mode.
// `/about` is public for the same reason as `/privacy`: it is the homepage
// Google's reviewers are given, and it must render without an account.
const publicPaths = new Set(['/','/login','/auth/callback','/privacy','/privacy/','/about','/about/']);
const protectedPrefixes = ['/admin','/clients','/engagements','/tasks','/staff','/quotations','/reports','/assistant','/messages','/portal'];

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return response;
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() { return request.cookies.getAll(); },
      setAll(cookiesToSet) {
        const secureContext = request.headers.get('x-forwarded-proto') === 'https' || request.nextUrl.protocol === 'https:';
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, {
          ...options,
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          secure: secureContext,
        }));
      },
    },
  });
  const { data: { user } } = await supabase.auth.getUser();
  const pathname = request.nextUrl.pathname;
  const protectedPage = protectedPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  if (protectedPage && !user) { const login = request.nextUrl.clone(); login.pathname = '/'; login.searchParams.set('error', 'sign_in_required'); return NextResponse.redirect(login); }
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|brand/|api/).*)'] };
