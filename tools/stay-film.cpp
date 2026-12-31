// Offline renderer for the two bundled, silent 8-second TV films.
// Build with clang++ -std=c++17 -O3 -pthread. Pipe RGB24 1920x1080 at 24 fps to ffmpeg.
#include <cmath>
#include <cstdio>
#include <algorithm>
#include <thread>
#include <vector>
using namespace std;
struct C {
  float r,g,b;
  C operator+(C v)const{return {r+v.r,g+v.g,b+v.b};}
  C operator*(float v)const{return {r*v,g*v,b*v};}
};
constexpr int W=1920,H=1080,N=4096;
constexpr float pi=3.14159265f;
float sat(float x){return max(0.f,min(1.f,x));}
float sq(float x){return x*x;}
float noise(int x,int y){
  unsigned h=unsigned(x)*0x9e3779b1u+unsigned(y)*0x85157af5u;
  h=(h^(h>>16))*0x7feb352du; h=(h^(h>>15))*0x846ca68bu;
  return float(h^(h>>16))/4294967296.f;
}
C mix(C a,C b,float t){return a*(1-t)+b*t;}
unsigned char frame[H][W][3];
C sky[1024][N];
struct Material{float nx,ny,rough,ao;};
Material stone[512][512];
bool dusk;
const C gold{1,.54f,.19f}, sun{1,.76f,.42f};
void maps(){
  // Procedural floating-point latitude/longitude sky. Keep solar radiance unclipped until tone mapping.
  for(int y=0;y<1024;y++)for(int x=0;x<N;x++){
    float a=(x-N/2)*2*pi/N,h=(y-512)*pi/1024;
    C high=dusk?C{.045f,.032f,.16f}:C{.02f,.165f,.29f};
    C horizon=dusk?C{1.45f,.29f,.16f}:C{1.38f,.78f,.35f};
    float haze=expf(-max(h,0.f)*5);
    float band=sin(12*h+sin(3*a))+.22f*sin(61*h+8*a)+.09f*sin(128*h+3*a);
    sky[y][x]=mix(high,horizon,haze)+sun*(.14f*sat(band)*haze+1.7f*expf(-16*sq(a-.08f)-29*sq(h-.12f)));
  }
  // Tileable tangent-space normal, roughness and ambient occlusion maps of ribbed plaster.
  for(int y=0;y<512;y++)for(int x=0;x<512;x++){
    float u=x*2*pi/512,v=y*2*pi/512,n=noise(x,y)-.5f;
    stone[y][x]={.38f*sin(32*u)+.09f*n,.03f*cos(9*v)+.06f*n,.51f+.18f*n+.14f*sin(u+v),.78f+.22f*cos(32*u)};
  }
}
C outside(float x,float y,float t,float rough){
  float z=.07f+.11f*t,dx=x-.09f,dy=y-z;
  float d=sqrtf(dx*dx+dy*dy);
  const C hdr=sky[clamp(512+int(atanf(y)*1024/pi),0,1023)][2048+int(atanf(x)*N/(2*pi))];
  C c=hdr+sun*(6*sat((.064f-d)/(rough+.002f))+.28f/(.035f+d*6));
  for(int i=0;i<4;i++){
    float a=x+i*2.3f,edge=.018f+(.095f-i*.016f)*(1-expf(-10*dx*dx))+
      (.022f*sin(9*a)+.014f*cos(19*a)+.006f*sin(53*a)+.002f*cos(109*a))-.017f*i;
    c=mix(c,mix(C{.037f,.072f,.108f},gold,.37f-.105f*i),sat(.5f+(edge-y)/(.003f+rough)));
  }
  return c;
}
C trace(float x,float y,float t){
  // A low camera looking down a three-bay arcade. Reflect the ray in the pool plane.
  bool mirror=y<-.061f;
  float path=mirror?.56f/(-y):100.f;
  float wave=mirror?.011f*sin(97*path+6*t+3*sin(21*x+12*t))+.005f*sin(41*path-8*t+17*x):0;
  float rough=mirror?.012f+.022f*sat(-y):0;
  float h=mirror?-y+wave:y;
  float u=x+wave*.23f;
  C light=outside(u,h,t,rough);
  float distance=12;
  for(int i=2;i>=0;i--){
    float depth=2.75f+1.4f*i-.46f*t;
    if(mirror && depth<path)continue;
    float a=u*depth, b=h*depth-(mirror?1.12f:0.f);
    float r=1.66f-i*.15f;
    float arch=sqrtf(a*a+sq(max(0.f,b-.35f)))-r;
    if(arch<0)continue;
    float bevel=sat(1-arch/.17f);
    const Material &m=stone[int(100*b+1024)&511][int(170*arch)&511];
    float side=.46f+.38f*cos(2.6f*a+b)+.1f*m.ny+.14f*m.nx;
    float penumbra=sat(.5f+(b+.44f-.18f*a)/(.11f+.14f*i));
    float ao=m.ao*(1-.55f*expf(-10*max(0.f,b+.56f)));
    C wall=dusk?C{.16f,.067f,.11f}:C{.17f,.125f,.086f};
    light=wall*((.62f+side)*(.48f+.52f*penumbra)*ao);
    // Warm light diffusing through the translucent alabaster reveal.
    C scatter={expf(-9*arch),expf(-13*arch),expf(-23*arch)};
    light=light+scatter*((.28f+.74f*side)*ao)+gold*(.3f*bevel*side/(.23f+m.rough));
    float trim=fabsf(arch-.192f);
    light=light+gold*(1.8f*sat((.012f-trim)/(.004f+rough))+.12f*expf(-32*trim));
    distance=depth;
  }
  // Integrate illuminated haze along the visible ray.
  float fog=0;
  for(int k=0;k<6;k++){
    float p=(k+.5f)*distance/6;
    fog+=sat(1-fabsf((u+.43f-.74f*h)*p+.32f+.18f*t)*1.6f);
  }
  light=light+sun*(.006f*fog*distance);
  if(mirror) light=mix(C{.012f,.048f,.072f},light,.68f*expf(2*y));
  return light;
}
int main(int argc,char**){
  dusk=argc>1;maps();
  for(int f=0;f<192;f++){
    float t=dusk?1-f/191.f:f/191.f;
    vector<thread> pool;
    for(int k=0;k<5;k++)pool.emplace_back([=]{
      for(int j=k;j<H;j+=5)for(int i=0;i<W;i++){
        float u=(i-W*.682f)/1050,h=(H*.61f-j)/1050;
        C c=trace(u,h,t);
        float dither=noise(i,j)-.5f;
        auto convert=[&](float v){return (unsigned char)clamp(255*sqrtf(v/(1+v))+dither,0.f,255.f);};
        frame[j][i][0]=convert(c.r);frame[j][i][1]=convert(c.g);frame[j][i][2]=convert(c.b);
      }
    });
    for(auto &thread:pool)thread.join();
    // Motion blur from eight shutter-time samples of each drifting dust mote.
    for(int n=0;n<170;n++)for(int q=0;q<8;q++){
      float s=t+q/(192.f*16),r=1.5f+6*noise(n,9);
      float x=noise(n,0)*W+34*sin(n+s*4),y=noise(n,1)*(H+340)-s*290;
      for(int j=max(0,int(y-r));j<min(H,int(y+r+1));j++)for(int i=max(0,int(x-r));i<min(W,int(x+r+1));i++){
        float a=sq(sat(1-(sq(i-x)+sq(j-y))/(r*r)))*(.45f+.5f*noise(n,3));
        for(int l=0;l<3;l++)frame[j][i][l]=min(255.f,frame[j][i][l]+a*(18-l*5));
      }
    }
    if(fwrite(frame,1,sizeof(frame),stdout)!=sizeof(frame))return 1;
  }
}
