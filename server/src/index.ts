import "dotenv/config";
import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import { createServer } from "http";
import { z } from "zod";
import { Company, User, Vehicle, Shipment, DeliveryEvent, Location, Audit } from "./models.js";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: process.env.CLIENT_ORIGIN || "http://localhost:5173", credentials: true } });
const PORT = Number(process.env.PORT || 4000);
const SECRET = process.env.JWT_SECRET || "";
if (SECRET.length < 32) console.warn("WARNING: Set JWT_SECRET to a private random value of at least 32 characters.");
app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173", credentials: true }));
app.use(express.json({ limit: "3mb" }));
app.use(cookieParser());

type AuthRequest = Request & { user?: { id: string; companyId: string; role: string; name: string } };
const tokenFor = (u: any) => jwt.sign({ id: String(u._id), companyId: String(u.companyId), role: u.role, name: u.name }, SECRET, { expiresIn: "8h" });
function auth(req: AuthRequest, res: Response, next: NextFunction) {
  const token = req.cookies?.rs_access || (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!token) return res.status(401).json({ message: "Please sign in." });
  try { req.user = jwt.verify(token, SECRET) as any; next(); } catch { res.status(401).json({ message: "Session expired. Please sign in again." }); }
}
function roles(...allowed: string[]) { return (req: AuthRequest, res: Response, next: NextFunction) => allowed.includes(req.user?.role || "") ? next() : res.status(403).json({ message: "Your role cannot perform this action." }); }
const tenant = (req: AuthRequest) => ({ companyId: req.user!.companyId });
const audit = (u: any, action: string, entity: string, entityId = "", detail = "") => Audit.create({ companyId: u.companyId, actorId: u.id, action, entity, entityId, detail }).catch(() => {});
const event = async (u: any, shipment: any, status: string, note: string, publicVisible = true) => {
  await DeliveryEvent.create({ companyId: u.companyId, shipmentId: shipment._id, status, note, createdBy: u.id, publicVisible });
  io.to(String(u.companyId)).emit("shipment:update", { id: String(shipment._id), trackingNumber: shipment.trackingNumber, status });
};
app.get("/api/v1/health", (_req, res) => res.json({ status: "ok", service: "RouteStock API" }));

app.get("/api/v1/auth/bootstrap-status", async (_req, res) => res.json({ needsSetup: (await Company.countDocuments()) === 0 }));
app.post("/api/v1/auth/bootstrap", async (req, res) => {
  if (await Company.countDocuments()) return res.status(409).json({ message: "Initial setup has already been completed." });
  const schema = z.object({ company: z.string().min(2), name: z.string().min(2), email: z.string().email(), password: z.string().min(8) });
  const p = schema.safeParse(req.body); if (!p.success) return res.status(400).json({ message: p.error.issues[0].message });
  const company = await Company.create({ name: p.data.company });
  const user = await User.create({ companyId: company._id, name: p.data.name, email: p.data.email.toLowerCase(), passwordHash: await bcrypt.hash(p.data.password, 12), role: "admin" });
  res.cookie("rs_access", tokenFor(user), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 8 * 60 * 60 * 1000 });
  res.status(201).json({ user: { id: user._id, name: user.name, email: user.email, role: user.role }, company: company.name });
});
app.post("/api/v1/auth/login", async (req, res) => {
  const email = String(req.body.email || "").toLowerCase();
  const user = await User.findOne({ email, active: true });
  if (!user || !(await bcrypt.compare(String(req.body.password || ""), user.passwordHash))) return res.status(401).json({ message: "Invalid email or password." });
  res.cookie("rs_access", tokenFor(user), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 8 * 60 * 60 * 1000 });
  res.json({ user: { id: user._id, name: user.name, email: user.email, role: user.role } });
});
app.post("/api/v1/auth/logout", (_req, res) => { res.clearCookie("rs_access"); res.json({ ok: true }); });
app.get("/api/v1/auth/me", auth, async (req: AuthRequest, res) => {
  const u = await User.findOne({ _id: req.user!.id, ...tenant(req) }).select("name email role");
  if (!u) return res.status(401).json({ message: "Account not found." });
  res.json({ user: { id: u._id, name: u.name, email: u.email, role: u.role } });
});

app.use("/api/v1", auth);
app.use("/api/v1", (req: AuthRequest, _res, next) => { io.to(String(req.user!.companyId)); next(); });
app.get("/api/v1/dashboard", async (req: AuthRequest, res) => {
  const t = tenant(req);
  const [total, inTransit, delivered, exceptions, drivers, vehicles, recent] = await Promise.all([
    Shipment.countDocuments(t), Shipment.countDocuments({ ...t, status: "in_transit" }),
    Shipment.countDocuments({ ...t, status: "delivered" }), Shipment.countDocuments({ ...t, status: { $in: ["failed","exception","returning"] } }),
    User.countDocuments({ ...t, role: "driver", active: true }), Vehicle.countDocuments({ ...t, status: "available" }),
    Shipment.find(t).sort({ createdAt: -1 }).limit(6).select("trackingNumber recipient destinationAddress status priority createdAt")
  ]);
  res.json({ stats: { total, inTransit, delivered, exceptions, drivers, availableVehicles: vehicles }, recent });
});
app.get("/api/v1/shipments", async (req: AuthRequest, res) => {
  const t = tenant(req), q = String(req.query.q || ""), status = String(req.query.status || "");
  const page = Math.max(1, Number(req.query.page || 1)), limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
  const filter: any = { ...t };
  if (status && status !== "all") filter.status = status;
  if (q) filter.$or = [{ trackingNumber: new RegExp(q, "i") }, { recipient: new RegExp(q, "i") }, { destinationAddress: new RegExp(q, "i") }];
  const [items, total] = await Promise.all([Shipment.find(filter).sort({ createdAt: -1 }).skip((page-1)*limit).limit(limit).populate("driverId", "name").populate("vehicleId", "plate"), Shipment.countDocuments(filter)]);
  res.json({ items, total, page, pages: Math.ceil(total / limit) });
});
app.post("/api/v1/shipments", roles("admin","manager","dispatcher","customer"), async (req: AuthRequest, res) => {
  const schema = z.object({ recipient: z.string().min(2), recipientEmail: z.string().email().optional().or(z.literal("")), pickupAddress: z.string().min(4), destinationAddress: z.string().min(4), packageDescription: z.string().min(2), weightKg: z.coerce.number().positive(), priority: z.enum(["low","normal","high","urgent"]).default("normal") });
  const p = schema.safeParse(req.body); if (!p.success) return res.status(400).json({ message: p.error.issues[0].message });
  const trackingNumber = "RS" + Math.random().toString(36).slice(2, 10).toUpperCase();
  const s = await Shipment.create({ ...p.data, ...tenant(req), trackingNumber, createdBy: req.user!.id, customerId: req.user!.role === "customer" ? req.user!.id : undefined });
  await event(req.user, s, "created", "Shipment created.");
  await audit(req.user, "created", "shipment", String(s._id));
  res.status(201).json(s);
});
app.patch("/api/v1/shipments/:id", roles("admin","manager","dispatcher"), async (req: AuthRequest, res) => {
  const allowed = ["recipient","recipientEmail","pickupAddress","destinationAddress","packageDescription","weightKg","priority"];
  const update: any = {}; for (const k of allowed) if (req.body[k] !== undefined) update[k] = req.body[k];
  const s = await Shipment.findOneAndUpdate({ _id: req.params.id, ...tenant(req), status: { $nin: ["delivered","cancelled"] } }, update, { new: true, runValidators: true });
  if (!s) return res.status(404).json({ message: "Shipment not found or cannot be edited." });
  await audit(req.user, "updated", "shipment", String(s._id)); res.json(s);
});
app.post("/api/v1/shipments/:id/cancel", roles("admin","manager","dispatcher"), async (req: AuthRequest, res) => {
  const s = await Shipment.findOne({ _id: req.params.id, ...tenant(req), status: { $in: ["created","assigned"] } });
  if (!s) return res.status(409).json({ message: "Only unstarted shipments can be cancelled." });
  s.status = "cancelled"; await s.save();
  if (s.vehicleId) await Vehicle.updateOne({ _id: s.vehicleId, ...tenant(req) }, { status: "available" });
  s.driverId = null; s.vehicleId = null; await s.save();
  await event(req.user, s, "cancelled", "Shipment cancelled."); res.json(s);
});
app.get("/api/v1/fleet", async (req: AuthRequest, res) => {
  const t = tenant(req);
  const [drivers, vehicles] = await Promise.all([User.find({ ...t, role: "driver" }).select("name email active"), Vehicle.find(t).sort({ createdAt: -1 })]);
  res.json({ drivers, vehicles });
});
app.post("/api/v1/fleet/drivers", roles("admin","manager"), async (req: AuthRequest, res) => {
  const p = z.object({ name: z.string().min(2), email: z.string().email(), password: z.string().min(8) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ message: p.error.issues[0].message });
  try { const d = await User.create({ ...tenant(req), ...p.data, email: p.data.email.toLowerCase(), passwordHash: await bcrypt.hash(p.data.password, 12), role: "driver" }); res.status(201).json({ id:d._id,name:d.name,email:d.email,role:d.role }); }
  catch { res.status(409).json({ message: "That email already exists in this workspace." }); }
});
app.post("/api/v1/fleet/vehicles", roles("admin","manager"), async (req: AuthRequest, res) => {
  const p = z.object({ plate: z.string().min(3), type: z.string().min(2), capacityKg: z.coerce.number().positive() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ message: p.error.issues[0].message });
  try { res.status(201).json(await Vehicle.create({ ...tenant(req), ...p.data, plate: p.data.plate.toUpperCase() })); }
  catch { res.status(409).json({ message: "Vehicle plate already exists." }); }
});
app.patch("/api/v1/fleet/vehicles/:id", roles("admin","manager"), async (req: AuthRequest, res) => {
  const v = await Vehicle.findOneAndUpdate({ _id:req.params.id, ...tenant(req), status: { $ne:"assigned" } }, { status:req.body.status }, { new:true });
  if (!v) return res.status(404).json({ message:"Vehicle not found or currently assigned." }); res.json(v);
});
app.get("/api/v1/dispatch/eligible", roles("admin","manager","dispatcher"), async (req: AuthRequest, res) => {
  const t = tenant(req); const [drivers, vehicles] = await Promise.all([User.find({ ...t, role:"driver", active:true }).select("name email"), Vehicle.find({ ...t, status:"available" })]);
  res.json({ drivers, vehicles });
});
app.post("/api/v1/dispatch/:id/assign", roles("admin","manager","dispatcher"), async (req: AuthRequest, res) => {
  const t = tenant(req), { driverId, vehicleId } = req.body;
  const s = await Shipment.findOne({ _id:req.params.id, ...t, status:{ $in:["created","assigned","exception"] } });
  const [d,v] = await Promise.all([User.findOne({ _id:driverId, ...t, role:"driver", active:true }), Vehicle.findOne({ _id:vehicleId, ...t, status:"available" })]);
  if (!s || !d || !v) return res.status(400).json({ message:"Choose an eligible shipment, driver and available vehicle." });
  if (Number(s.weightKg || 0) > Number(v.capacityKg)) return res.status(400).json({ message:"Vehicle capacity is too low for this shipment." });
  const previous = { driverId:s.driverId, vehicleId:s.vehicleId };
  if (s.vehicleId && String(s.vehicleId) !== String(v._id)) await Vehicle.updateOne({ _id:s.vehicleId, ...t }, { status:"available" });
  s.driverId=d._id; s.vehicleId=v._id; s.status="assigned"; await s.save(); v.status="assigned"; await v.save();
  await event(req.user, s, "assigned", `Assigned to ${d.name} · ${v.plate}.`);
  await audit(req.user,"assigned","shipment",String(s._id),JSON.stringify(previous)); res.json(s);
});
app.get("/api/v1/driver/assignments", roles("driver"), async (req: AuthRequest, res) => res.json(await Shipment.find({ ...tenant(req), driverId:req.user!.id, status:{ $nin:["delivered","cancelled"] } }).populate("vehicleId","plate type")));
app.post("/api/v1/driver/shipments/:id/status", roles("driver","admin","manager","dispatcher"), async (req: AuthRequest, res) => {
  const valid = ["picked_up","in_transit","delivered","failed","exception","returning"];
  if (!valid.includes(req.body.status)) return res.status(400).json({ message:"Invalid delivery status." });
  const filter: any = { _id:req.params.id, ...tenant(req) }; if (req.user!.role === "driver") filter.driverId = req.user!.id;
  const s = await Shipment.findOne(filter); if (!s) return res.status(404).json({ message:"Assigned shipment not found." });
  if (req.body.status === "delivered" && (!req.body.code || String(req.body.code).length < 4)) return res.status(400).json({ message:"Enter the customer delivery code to complete delivery." });
  s.status=req.body.status; await s.save();
  await event(req.user,s,req.body.status,String(req.body.note || `Status changed to ${req.body.status.replace("_"," ")}.`));
  if (["delivered","failed","returning"].includes(s.status) && s.vehicleId) { await Vehicle.updateOne({ _id:s.vehicleId, ...tenant(req) }, { status:"available" }); s.vehicleId=null; if (s.status==="delivered" || s.status==="failed") s.driverId=null; await s.save(); }
  await audit(req.user,"status_changed","shipment",String(s._id),req.body.status); res.json(s);
});
app.post("/api/v1/driver/location", roles("driver"), async (req: AuthRequest, res) => {
  const p=z.object({ shipmentId:z.string(), lat:z.number().min(-90).max(90), lng:z.number().min(-180).max(180) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ message:"Invalid location." });
  const s=await Shipment.findOne({ _id:p.data.shipmentId, ...tenant(req), driverId:req.user!.id, status:"in_transit" });
  if (!s) return res.status(404).json({ message:"No active assigned shipment." });
  await Location.create({ ...tenant(req), driverId:req.user!.id, shipmentId:s._id, lat:p.data.lat, lng:p.data.lng });
  io.to(String(req.user!.companyId)).emit("driver:location",{ shipmentId:String(s._id), driverId:req.user!.id, lat:p.data.lat, lng:p.data.lng, at:new Date() });
  res.json({ ok:true });
});
app.get("/api/v1/operations/locations", roles("admin","manager","dispatcher"), async (req: AuthRequest,res) => {
  const t=tenant(req); const locs=await Location.aggregate([{ $match:{ companyId:new mongoose.Types.ObjectId(t.companyId) } },{ $sort:{ recordedAt:-1 } },{ $group:{ _id:"$driverId", latest:{ $first:"$$ROOT" } } }]);
  const ids=locs.map(x=>x._id); const drivers=await User.find({ _id:{ $in:ids }, ...t }).select("name");
  res.json(locs.map(x=>({ ...x.latest, driverName:drivers.find(d=>String(d._id)===String(x._id))?.name || "Driver" })));
});
app.get("/api/v1/shipments/:id/events", async (req: AuthRequest,res) => {
  const s=await Shipment.findOne({ _id:req.params.id, ...tenant(req) }); if(!s) return res.status(404).json({message:"Shipment not found."});
  res.json(await DeliveryEvent.find({ shipmentId:s._id, ...tenant(req) }).sort({createdAt:1}));
});
app.get("/api/v1/analytics", roles("admin","manager"), async (req: AuthRequest,res) => {
  const t=tenant(req); const byStatus=await Shipment.aggregate([{ $match:{companyId:new mongoose.Types.ObjectId(t.companyId)} },{ $group:{_id:"$status",count:{$sum:1}} },{ $sort:{count:-1} }]);
  const month=await Shipment.aggregate([{ $match:{companyId:new mongoose.Types.ObjectId(t.companyId),createdAt:{$gte:new Date(Date.now()-30*86400000)}} },{ $group:{_id:{$dateToString:{format:"%Y-%m-%d",date:"$createdAt"}},count:{$sum:1}} },{ $sort:{_id:1} }]);
  res.json({byStatus,month});
});
app.get("/api/v1/audit", roles("admin","manager"), async (req: AuthRequest,res) => res.json(await Audit.find(tenant(req)).sort({createdAt:-1}).limit(100)));
app.get("/api/v1/track/:tracking", async (req,res) => {
  const s=await Shipment.findOne({trackingNumber:String(req.params.tracking).toUpperCase()}).select("trackingNumber recipient status priority createdAt updatedAt");
  if(!s) return res.status(404).json({message:"Tracking number not found."});
  const events=await DeliveryEvent.find({shipmentId:s._id,companyId:s.get("companyId"),publicVisible:true}).sort({createdAt:1}).select("status note createdAt");
  res.json({shipment:s,events});
});
app.get("/api/v1/route", auth, async (req,res) => {
  const { fromLat,fromLng,toLat,toLng }=req.query; const vals=[fromLat,fromLng,toLat,toLng].map(Number);
  if(vals.some(v=>!Number.isFinite(v))) return res.status(400).json({message:"Coordinates required."});
  const [a,b,c,d]=vals; const rad=(x:number)=>x*Math.PI/180; const h=2*6371*Math.asin(Math.sqrt(Math.sin(rad(c-a)/2)**2+Math.cos(rad(a))*Math.cos(rad(c))*Math.sin(rad(d-b)/2)**2));
  try { const r=await fetch(`https://router.project-osrm.org/route/v1/driving/${b},${a};${d},${c}?overview=false`); const j:any=await r.json(); if(j.routes?.[0]) return res.json({distanceKm:j.routes[0].distance/1000,durationMinutes:j.routes[0].duration/60,source:"OSRM road route"}); } catch {}
  res.json({distanceKm:h,durationMinutes:h/35*60,source:"Straight-line fallback estimate"});
});

io.on("connection", socket => { const token=socket.handshake.auth?.token; if(token) { try { const p:any=jwt.verify(token,SECRET); socket.join(String(p.companyId)); } catch {} } });
app.use((err:any,_req:Request,res:Response,_next:NextFunction)=>{ console.error(err); res.status(500).json({message:"Unexpected server error."}); });
mongoose.connect(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/routestock").then(()=>httpServer.listen(PORT,()=>console.log(`RouteStock API listening on ${PORT}`))).catch(e=>{console.error("MongoDB connection failed:",e);process.exit(1);});
