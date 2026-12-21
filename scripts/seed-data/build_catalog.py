"""Builds catalog.json and one sample picture per item. Run once: python3 build_catalog.py (needs Pillow)."""
import json, os, math
from PIL import Image, ImageDraw, ImageFont

P = lambda slug, cat, name, brand, rating, volt, btype, price, war, desc: dict(slug=slug, category=cat, name=name, brand=brand, rating=rating, systemVoltage=volt, batteryType=btype, price=price, warrantyYears=war, description=desc)
products = [
 P('panel-jinko-550','panel','Tiger Neo 550W Mono Panel','Jinko Solar',550,None,None,135000,12,'550W N-type monocrystalline panel. High efficiency, good in Nigerian heat and low light.'),
 P('panel-longi-550','panel','Hi-MO 5 550W Mono Panel','LONGi',550,None,None,138000,12,'550W half-cut monocrystalline panel with 25-year performance warranty.'),
 P('panel-canadian-450','panel','HiKu 450W Mono Panel','Canadian Solar',450,None,None,112000,12,'450W monocrystalline panel, a reliable all-rounder for homes and shops.'),
 P('panel-trina-600','panel','Vertex 600W Mono Panel','Trina Solar',600,None,None,152000,12,'600W large-format panel for bigger systems. Fewer panels, less roof work.'),
 P('panel-risen-400','panel','Titan 400W Mono Panel','Risen Energy',400,None,None,98000,10,'400W monocrystalline panel for compact starter systems.'),
 P('inv-felicity-1000','inverter','IVEM 1kVA Inverter 12V','Felicity Solar',1,12,None,195000,2,'1kVA pure sine wave inverter with built-in charger. Lights, fans, TV, decoder and phone charging for a small home.'),
 P('inv-felicity-1500','inverter','IVEM 1.5kVA Hybrid Inverter 24V','Felicity Solar',1.5,24,None,265000,2,'1.5kVA pure sine wave hybrid inverter with built-in MPPT charger. Ideal for lights, fans, TV and laptops.'),
 P('inv-growatt-3500','inverter','SPF 3500ES 3.5kVA Hybrid Inverter 24V','Growatt',3.5,24,None,520000,3,'3.5kVA off-grid hybrid inverter with MPPT. Runs a fridge, TV, lights and a small AC.'),
 P('inv-growatt-5000','inverter','SPF 5000ES 5kVA Hybrid Inverter 48V','Growatt',5,48,None,780000,3,'5kVA 48V hybrid inverter with 80A MPPT. The popular choice for a full home.'),
 P('inv-deye-8000','inverter','SUN-8K Hybrid Inverter 8kVA 48V','Deye',8,48,None,1650000,5,'8kVA hybrid inverter, expandable, with Wi-Fi monitoring. For large homes and estates.'),
 P('inv-mustpv-10000','inverter','PH1800 10kVA Inverter 48V','Must',10,48,None,1900000,3,'10kVA 48V inverter for shops, clinics and small businesses.'),
 P('bat-luminous-12-100','battery','12V 100Ah Gel Battery','Luminous',1.2,12,'gel',170000,2,'Deep-cycle sealed gel battery, maintenance free. A good first battery for small systems.'),
 P('bat-luminous-12-200','battery','12V 200Ah Gel Battery','Luminous',2.4,12,'gel',310000,2,'Deep-cycle sealed gel battery. Maintenance free. Use in pairs on 24V systems.'),
 P('bat-rhino-12-220','battery','12V 220Ah Tubular Battery','Rhino',2.64,12,'tubular',295000,2,'Tubular plate deep-cycle battery. Tough, long life, widely serviced.'),
 P('bat-pylontech-3550','battery','US3000C 3.55kWh Lithium Battery 48V','Pylontech',3.55,48,'lithium',1450000,5,'LiFePO4 rack battery, 6000+ cycles, stackable. Includes BMS and communication cable.'),
 P('bat-felicity-5120','battery','LPBF 5.12kWh Lithium Battery 48V','Felicity Solar',5.12,48,'lithium',1950000,5,'LiFePO4 100Ah 48V wall or rack battery with smart BMS.'),
 P('bat-felicity-24-2560','battery','LPBA 2.56kWh Lithium Battery 24V','Felicity Solar',2.56,24,'lithium',1050000,5,'LiFePO4 24V 100Ah battery for smaller lithium systems.'),
 P('ctl-epever-60','controller','Tracer 6415AN 60A MPPT Controller','EPEver',60,48,None,135000,2,'60A MPPT charge controller, 12/24/48V auto detect, LCD display.'),
 P('ctl-pwm-30','controller','30A PWM Charge Controller','Generic',30,12,None,28000,1,'30A PWM controller with dual USB. For small 12V systems.'),
 P('mnt-roof-4','mounting','Aluminium Roof Rail Kit (4 panels)','SolarFix',None,None,None,85000,5,'Anodised aluminium rails, hooks and clamps for 4 panels on a roof.'),
 P('mnt-ground-6','mounting','Ground Mount Frame (6 panels)','SolarFix',None,None,None,165000,5,'Galvanised steel ground frame for 6 panels, adjustable tilt.'),
 P('cab-6mm-100','cable','6mm² Solar DC Cable 100m (Red/Black)','Helukabel',None,None,None,95000,2,'Double insulated UV resistant solar cable, 100m roll.'),
 P('con-mc4-10','connector','MC4 Connector Pairs (10 pack)','Stäubli',None,None,None,6500,1,'Weatherproof MC4 male/female connectors, 10 pairs.'),
 P('prot-dc-63','protection','63A DC Circuit Breaker 2-Pole','Schneider',63,None,None,9500,2,'DC rated 2-pole breaker for battery and PV protection.'),
 P('spd-dc','surge_protection','DC Surge Protection Device 1000V','Dehn',None,None,None,18500,2,'Type 2 DC surge protector for PV strings.'),
 P('dist-combiner','distribution','PV Combiner Box 2-in 1-out','SolarFix',None,None,None,42000,2,'IP65 combiner box with breakers and surge protection fitted.'),
 P('earth-kit','earthing','Earthing & Lightning Protection Kit','Dehn',None,None,None,35000,2,'Copper earth rod, clamps and 16mm² earth cable.'),
 P('meter-smart','meter','Smart Energy Meter (single phase)','Eastron',None,None,None,28000,2,'Measures energy in and out, with Wi-Fi reporting.'),
 P('mon-wifi','monitoring','Wi-Fi Monitoring Dongle','Growatt',None,None,None,24000,1,'Watch your solar production and battery on your phone.'),
 P('ats-63','transfer_switch','63A Automatic Transfer Switch','Chint',63,None,None,22000,2,'Switches between solar, grid and generator automatically.'),
 P('ems-load','energy_management','Smart Load Controller','Shelly',None,None,None,65000,2,'Schedules heavy loads like water heaters to run on spare solar power.'),
 P('port-jackery-1000','portable_power','Explorer 1000 Portable Power Station','Jackery',1.0,None,None,950000,2,'1kWh portable power station with solar input. Camping, shops and backup.'),
 P('gen-dual-3500','generator','Dual Fuel Generator 3.5kVA','Honda',3.5,None,None,520000,1,'Quiet petrol/gas generator, a good partner for a solar system.'),
 P('pump-750','pump','Solar Surface Water Pump 750W','Lorentz',750,None,None,340000,2,'Solar water pump for boreholes and tanks, with controller.'),
 P('street-60','streetlight','60W All-in-One Solar Streetlight','Sresky',60,None,None,95000,3,'Integrated panel, battery and LED. Motion sensor, dusk-to-dawn.'),
 P('light-100','lighting','100W Solar Flood Light with Remote','Sresky',100,None,None,28000,1,'IP66 solar flood light with remote control, ideal for compounds and shops.'),
 P('kit-1kwp','kit','Solar Home Kit 1kWp','Felicity Solar',1,None,None,620000,2,'Panels, inverter, battery and wiring in one box. Quick to install.'),
 P('acc-clean','accessory','Solar Panel Cleaning Kit','SolarFix',None,None,None,14000,0,'Extendable brush, squeegee and soft cloths for panel cleaning.'),
]
def D(slug,title,desc,parts,extras,lease,rent,eaas,war=5,always=False): return dict(slug=slug,title=title,description=desc,parts=parts,extras=extras,lease=lease,rent=rent,eaas=eaas,warrantyYears=war,always=always)
deals = [
 D('deal-small-lite','Small Home Lite 1kVA','Made for a one or two room home: lights, fans, TV, decoder and phone charging. Our most affordable solar system, a good first step off the generator.',
   [['inv-felicity-1000',1],['bat-luminous-12-100',2],['panel-jinko-550',2]],[['Cables, breakers and mounting kit',1,45000]],True,True,None,3,True),
 D('deal-small-plus','Small Home Plus 1.5kVA','For a small flat or two-bedroom home: add a fridge or a small freezer to your lights, fans and TV. Gel batteries keep the price low.',
   [['inv-felicity-1500',1],['bat-luminous-12-100',2],['panel-jinko-550',2]],[['Cables, breakers and mounting kit',1,60000]],True,True,None,3,True),
 D('deal-small-lithium','Small Home Lithium 1.5kVA','The long-life option for a small home: a lithium battery that lasts years longer, lighter and with more usable power than gel. Runs a fridge, TV, lights and fans.',
   [['inv-felicity-1500',1],['bat-felicity-24-2560',1],['panel-longi-550',2]],[['Cables, breakers and mounting kit',1,80000]],True,True,None,5,True),
 D('deal-starter','Starter Home Backup 1.5kVA','Lights, fans, TV and phone charging through NEPA outages. The cheapest way to start with solar.',
   [['inv-felicity-1500',1],['bat-luminous-12-200',2],['panel-risen-400',4]],[['Cables, breakers and mounting kit',1,70000]],True,True,None),
 D('deal-shop','Shop Essentials 3.5kVA','Keeps a small shop running: lights, fridge, POS and a fan. Tubular batteries for long life at a friendly price.',
   [['inv-growatt-3500',1],['bat-rhino-12-220',4],['panel-canadian-450',6]],[['Cables, breakers and mounting kit',1,110000]],True,True,None),
 D('deal-family','Family Comfort 5kVA Lithium','A full-home system with lithium storage: fridge, freezer, TV, lights and a small AC.',
   [['inv-growatt-5000',1],['bat-pylontech-3550',2],['panel-jinko-550',8]],[['Cables, breakers and mounting kit',1,150000]],True,True,dict(tenor=36,ret=24,inst=150000)),
 D('deal-family-plus','Family Plus 5kVA Max Storage','More battery for long nights and heavier use. Runs most of the house on a good day.',
   [['inv-growatt-5000',1],['bat-felicity-5120',2],['panel-longi-550',10]],[['Cables, breakers and mounting kit',1,170000]],True,False,dict(tenor=48,ret=24,inst=180000)),
 D('deal-estate','Estate Power 8kVA','For large homes and duplexes: air conditioners, pumps and everything else, with room to grow.',
   [['inv-deye-8000',1],['bat-pylontech-3550',4],['panel-jinko-550',12]],[['Cables, breakers and mounting kit',1,230000]],True,False,dict(tenor=60,ret=22,inst=250000),10),
 D('deal-business','Business Pro 10kVA','Clinics, offices and small factories: reliable day-and-night power that cuts the diesel bill.',
   [['inv-mustpv-10000',1],['bat-felicity-5120',4],['panel-trina-600',16]],[['Cables, breakers and mounting kit',1,300000]],True,False,dict(tenor=60,ret=22,inst=350000),10),
 D('deal-install-kit','Installation Essentials Kit','Everything for a safe install: cable, connectors, breakers, surge protection, combiner box and earthing.',
   [['cab-6mm-100',1],['con-mc4-10',2],['prot-dc-63',2],['spd-dc',1],['dist-combiner',1],['earth-kit',1]],[],False,False,None,2),
]
json.dump(dict(products=products,deals=deals),open('catalog.json','w'),indent=1,ensure_ascii=False)

# ---------- pictures ----------
W,H=900,675
FB='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'; FR='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
f=lambda s,b=False: ImageFont.truetype(FB if b else FR,s)
GREEN=(16,69,46); AMBER=(245,158,11)
tint={'panel':(222,236,246),'inverter':(232,240,232),'battery':(236,243,226),'kit':(250,240,214)}
def grad(c1,c2):
    im=Image.new('RGB',(W,H)); d=ImageDraw.Draw(im)
    for y in range(H): t=y/H; d.line([(0,y),(W,y)],fill=tuple(int(c1[i]*(1-t)+c2[i]*t) for i in range(3)))
    return im
def glyph(d,cat,cx,cy):
    if cat=='panel' or cat in('mounting',):
        x0,y0,x1,y1=cx-220,cy-130,cx+220,cy+130
        d.polygon([(x0+40,y0),(x1+40,y0),(x1,y1),(x0,y1)],fill=(28,58,110),outline=(190,200,215))
        for i in range(1,6):
            xa=x0+(x1-x0)*i/6; d.line([(xa+40-40*0,y0),(xa,y1)],fill=(150,170,205),width=2)
        for j in range(1,4):
            yy=y0+(y1-y0)*j/4; d.line([(x0+40-40*j/4,yy),(x1+40-40*j/4,yy)],fill=(150,170,205),width=2)
        d.rectangle([cx-30,y1,cx+30,y1+40],fill=(120,125,135))
    elif cat in('inverter','energy_management','transfer_switch','distribution','monitoring'):
        d.rounded_rectangle([cx-170,cy-150,cx+170,cy+150],24,fill=(235,238,242),outline=(90,100,110),width=5)
        d.rounded_rectangle([cx-110,cy-110,cx+110,cy-30],10,fill=(20,45,40)); d.text((cx-70,cy-95),'230V  50Hz',font=f(24,True),fill=(120,240,160))
        for i in range(3): d.ellipse([cx-100+i*80,cy+20,cx-60+i*80,cy+60],fill=(AMBER if i==0 else (90,170,110)))
        for i in range(8): d.line([(cx-130+i*34,cy+100),(cx-130+i*34,cy+130)],fill=(150,155,160),width=5)
    elif cat in('battery','portable_power'):
        d.rounded_rectangle([cx-190,cy-110,cx+190,cy+130],18,fill=(38,52,48),outline=(20,30,28),width=5)
        d.rectangle([cx-140,cy-140,cx-90,cy-110],fill=(200,60,50)); d.rectangle([cx+90,cy-140,cx+140,cy-110],fill=(40,40,40))
        for i in range(4): d.rounded_rectangle([cx-140+i*72,cy-60,cx-95+i*72,cy+40],6,fill=(90,200,120) if i<3 else (70,85,80))
        d.text((cx-60,cy+55),'LiFePO4' if cat=='battery' else 'POWER',font=f(34,True),fill=(220,235,225))
    elif cat in('cable','connector','earthing','protection','surge_protection','meter'):
        if cat in('cable','connector'):
            for r,c in ((120,(30,30,30)),(95,(190,40,40)),(70,(30,30,30)),(45,(190,40,40))): d.ellipse([cx-r*1.4,cy-r,cx+r*1.4,cy+r],outline=c,width=14)
        elif cat=='meter':
            d.rounded_rectangle([cx-120,cy-150,cx+120,cy+150],18,fill=(240,240,240),outline=(80,80,80),width=5); d.rounded_rectangle([cx-90,cy-110,cx+90,cy-30],8,fill=(30,50,45)); d.text((cx-70,cy-95),'0054.2',font=f(36,True),fill=(130,240,170)); d.text((cx-55,cy+10),'kWh',font=f(32,True),fill=(60,60,60))
        else:
            d.rounded_rectangle([cx-80,cy-150,cx+80,cy+150],14,fill=(230,232,236),outline=(80,85,95),width=5); d.rounded_rectangle([cx-30,cy-90,cx+30,cy+20],8,fill=(AMBER)); d.text((cx-24,cy+50),'DC',font=f(40,True),fill=(60,60,60))
    elif cat in('streetlight','lighting'):
        d.rectangle([cx-10,cy-60,cx+10,cy+170],fill=(90,95,100)); d.rounded_rectangle([cx-150,cy-130,cx+150,cy-60],12,fill=(30,58,110)); d.rounded_rectangle([cx+20,cy-50,cx+140,cy-20],10,fill=(255,235,150))
        for a in range(-50,60,25): d.line([(cx+80,cy-20),(cx+80+a*2,cy+80)],fill=(255,240,170),width=3)
    elif cat=='pump':
        d.ellipse([cx-120,cy-60,cx+120,cy+120],fill=(40,110,160),outline=(20,60,95),width=5); d.rectangle([cx-30,cy-140,cx+30,cy-50],fill=(120,130,140)); d.rectangle([cx+110,cy+20,cx+210,cy+60],fill=(120,130,140))
    elif cat=='generator':
        d.rounded_rectangle([cx-180,cy-110,cx+180,cy+110],18,fill=(200,50,40),outline=(110,25,20),width=5); d.rectangle([cx-180,cy+110,cx+180,cy+140],fill=(60,60,60)); d.ellipse([cx-80,cy-60,cx+80,cy+60],fill=(235,235,235)); d.text((cx-45,cy-24),'GEN',font=f(36,True),fill=(60,60,60))
    elif cat=='kit':
        glyph(d,'panel',cx-80,cy-30); d.rounded_rectangle([cx+90,cy+20,cx+230,cy+150],10,fill=(235,238,242),outline=(90,100,110),width=4)
    else:
        d.rounded_rectangle([cx-130,cy-110,cx+130,cy+110],18,fill=(235,235,235),outline=(120,120,120),width=5); d.line([(cx-130,cy-30),(cx+130,cy-30)],fill=(120,120,120),width=4)
def fit(d,text,font_size,maxw):
    s=font_size
    while d.textlength(text,font=f(s,True))>maxw and s>16: s-=2
    return f(s,True)
def picture(path,cat,title,sub,brand):
    im=grad(tint.get(cat,(238,242,240)),(255,255,255)); d=ImageDraw.Draw(im)
    d.rounded_rectangle([40,40,W-40,H-40],36,fill=(255,255,255),outline=(215,222,218),width=3)
    glyph(d,cat,W//2,235)
    d.rectangle([40,470,W-40,H-40],fill=GREEN) ; d.rounded_rectangle([40,430,W-40,H-40],36,fill=GREEN); d.rectangle([40,430,W-40,470],fill=GREEN)
    d.text((80,462),brand.upper(),font=f(24,True),fill=AMBER)
    d.text((80,498),title,font=fit(d,title,40,W-160),fill=(255,255,255))
    d.text((80,560),sub,font=fit(d,sub,26,W-160),fill=(200,225,210))
    d.text((W-250,H-86),'SAMPLE IMAGE',font=f(20,True),fill=(120,170,145))
    im.save(path,'JPEG',quality=82,optimize=True)
def spec(p):
    r=p['rating']; c=p['category']
    unit={'panel':'W','inverter':'kVA','battery':'kWh','controller':'A','portable_power':'kWh','generator':'kVA','pump':'W','streetlight':'W','lighting':'W','kit':'kWp'}.get(c)
    s=[f'{r:g}{unit}'] if r and unit else []
    if p['systemVoltage']: s.append(f"{p['systemVoltage']}V")
    if p['batteryType']: s.append(p['batteryType'].capitalize())
    return ' · '.join(s) or p['category'].replace('_',' ').title()
for p in products: picture(f"images/{p['slug']}.jpg",p['category'],p['name'],spec(p),p['brand'])
for d in deals:
    core=[x for x in d['parts'] if x[0].startswith(('panel','inv','bat'))]
    cat='kit' if core else 'accessory'
    picture(f"images/{d['slug']}.jpg",cat,d['title'],'Complete system deal' if core else 'Installation bundle','TerraVoltix deal')
print(len(products),'products',len(deals),'deals')
