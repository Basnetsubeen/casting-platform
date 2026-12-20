import socket,struct,subprocess
import sys,json
gateway=sys.argv[1]
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.setsockopt(socket.SOL_SOCKET,socket.SO_BROADCAST,1)
s.setsockopt(socket.SOL_SOCKET,socket.SO_BINDTODEVICE,b'test0\0')
s.bind(('',68));s.settimeout(12)
mac=socket.socket(socket.AF_PACKET,socket.SOCK_RAW)
mac.bind(('test0',0))
head=struct.pack('!BBBBIHH16x16s192xI',1,1,6,0,4581,0,32768,mac.getsockname()[4],0x63825363)
def dhcp(kind,opt):
 s.sendto(head+bytes([53,1,kind,55,1,114])+opt+bytes([255])+bytes(64),('255.255.255.255',67))
 m=s.recv(1600)
 assert m[0]==2 and m[4:8]==head[4:8] and m[240:243]==bytes([53,1,2 if kind==1 else 5])
 assert ("http://"+gateway+":5173/?view=portal").encode() in m,repr(m)
 return m[16:20]
ip=dhcp(1,b'')
assert 11<=ip[-1]<=55
assert dhcp(3,bytes([50,4])+ip+bytes([54,4])+socket.inet_aton(gateway))==ip
print(socket.inet_ntoa(ip))
subprocess.check_call(["ip","addr","add",socket.inet_ntoa(ip)+"/24","dev","test0"])
subprocess.check_call(["ip","route","add","default","via",gateway])
