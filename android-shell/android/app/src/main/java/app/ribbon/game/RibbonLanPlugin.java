package app.ribbon.game;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Enumeration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

@CapacitorPlugin(
        name = "RibbonLan",
        permissions = {
                @Permission(strings = { Manifest.permission.NEARBY_WIFI_DEVICES }, alias = "nearby")
        }
)
public class RibbonLanPlugin extends Plugin {
    private static final String TAG = "RibbonLan";
    private static final int UDP_PORT = 47821;
    private static final int TCP_PORT = 47822;
    private static final String SERVICE_TYPE = "_ribbon._tcp.";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String, Peer> peers = new ConcurrentHashMap<>();
    private final AtomicInteger peerSeq = new AtomicInteger(1);
    private final ArrayDeque<NsdServiceInfo> resolveQueue = new ArrayDeque<>();

    private volatile boolean hosting = false;
    private volatile boolean browsing = false;
    private volatile boolean resolving = false;
    private boolean askedNearby = false;
    private String hostId = "";
    private String hostName = "Rider";
    private int hostColor = 0;
    private int listenPort = TCP_PORT;

    private ServerSocket server;
    private DatagramSocket beaconSock;
    private DatagramSocket listenSock;
    private Socket guestSock;
    private WifiManager.MulticastLock multicastLock;
    private Thread acceptThread;
    private Thread beaconThread;
    private Thread listenThread;
    private Thread guestReadThread;

    private NsdManager nsd;
    private NsdManager.RegistrationListener regListener;
    private NsdManager.DiscoveryListener discListener;

    @PluginMethod
    public void startHost(PluginCall call) {
        if (!nearbyGate(call)) return;
        runHost(call);
    }

    @PluginMethod
    public void startBrowse(PluginCall call) {
        if (!nearbyGate(call)) return;
        runBrowse(call);
    }

    @PermissionCallback
    private void afterNearby(PluginCall call) {
        if ("startBrowse".equals(call.getMethodName())) runBrowse(call);
        else runHost(call);
    }

    private boolean nearbyGate(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || askedNearby) return true;
        Context ctx = getContext();
        if (ctx == null) return true;
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.NEARBY_WIFI_DEVICES) == PackageManager.PERMISSION_GRANTED) {
            return true;
        }
        askedNearby = true;
        try {
            requestPermissionForAlias("nearby", call, "afterNearby");
        } catch (Exception e) {
            Log.w(TAG, "nearby permission", e);
            if ("startBrowse".equals(call.getMethodName())) runBrowse(call);
            else runHost(call);
        }
        return false;
    }

    private void runHost(PluginCall call) {
        String id = call.getString("id", "");
        String name = call.getString("name", "Rider");
        Integer colorObj = call.getInt("color", 0);
        int color = colorObj == null ? 0 : colorObj;
        if (color < 0 || color > 5) color = 0;
        if (id == null || !id.matches("[A-Za-z0-9]{1,16}")) id = "h" + Integer.toHexString((int) (Math.random() * 0xfffffff));
        if (name == null) name = "Rider";
        name = name.replaceAll("[\\p{Cntrl}]", " ").trim();
        if (name.isEmpty()) name = "Rider";
        if (name.length() > 14) name = name.substring(0, 14);
        final String finalId = id;
        final String finalName = name;
        final int finalColor = color;
        getBridge().execute(() -> {
            try {
                stopHostInternal();
                hosting = true;
                hostId = finalId;
                hostName = finalName;
                hostColor = finalColor;
                listenPort = bindServer();
                acquireMulticast();
                startBeacon();
                registerNsd();
                JSObject ret = new JSObject();
                ret.put("port", listenPort);
                call.resolve(ret);
            } catch (Exception e) {
                Log.w(TAG, "startHost", e);
                hosting = false;
                call.reject("Couldn't broadcast on this Wi-Fi");
            }
        });
    }

    private void runBrowse(PluginCall call) {
        getBridge().execute(() -> {
            try {
                stopBrowseInternal();
                browsing = true;
                acquireMulticast();
                startListen();
                discoverNsd();
                call.resolve();
            } catch (Exception e) {
                Log.w(TAG, "startBrowse", e);
                browsing = false;
                call.reject("Couldn't listen for games");
            }
        });
    }

    @PluginMethod
    public void stopHost(PluginCall call) {
        getBridge().execute(() -> {
            stopHostInternal();
            call.resolve();
        });
    }

    @PluginMethod
    public void stopBrowse(PluginCall call) {
        getBridge().execute(() -> {
            stopBrowseInternal();
            call.resolve();
        });
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String host = call.getString("host", "");
        Integer port = call.getInt("port", TCP_PORT);
        if (host == null || host.isEmpty() || "local".equals(host)) {
            call.reject("That game isn't on the network");
            return;
        }
        final int usePort = port == null ? TCP_PORT : port;
        getBridge().execute(() -> {
            try {
                closeGuest();
                Socket socket = new Socket();
                socket.setTcpNoDelay(true);
                socket.setKeepAlive(true);
                Network wifi = wifiNetwork();
                if (wifi != null) {
                    try {
                        wifi.bindSocket(socket);
                    } catch (Exception ignored) {
                    }
                }
                socket.connect(new InetSocketAddress(host, usePort), 4000);
                guestSock = socket;
                guestReadThread = new Thread(() -> readLoop("host", socket), "ribbon-guest");
                guestReadThread.start();
                call.resolve();
            } catch (Exception e) {
                Log.w(TAG, "connect", e);
                closeGuest();
                call.reject("Couldn't join that game");
            }
        });
    }

    @PluginMethod
    public void send(PluginCall call) {
        String peerId = call.getString("peerId", "*");
        String text = call.getString("text", "");
        if (text == null) text = "";
        if (text.indexOf('\n') >= 0) text = text.replace('\n', ' ');
        final String line = text;
        final String target = peerId == null ? "*" : peerId;
        try {
            if (guestSock != null) {
                write(guestSock.getOutputStream(), line);
            } else if ("*".equals(target)) {
                for (Peer peer : peers.values()) write(peer.out, line);
            } else {
                Peer peer = peers.get(target);
                if (peer != null) write(peer.out, line);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Send failed");
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        String peerId = call.getString("peerId", "");
        if (guestSock != null) closeGuest();
        if (peerId != null && !peerId.isEmpty()) {
            Peer peer = peers.remove(peerId);
            if (peer != null) closeQuiet(peer.socket);
        }
        call.resolve();
    }

    @PluginMethod
    public void stopAll(PluginCall call) {
        getBridge().execute(() -> {
            stopHostInternal();
            stopBrowseInternal();
            closeGuest();
            releaseMulticast();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        stopHostInternal();
        stopBrowseInternal();
        closeGuest();
        releaseMulticast();
    }

    private int bindServer() throws Exception {
        IOException last = new IOException("no port");
        for (int i = 0; i < 8; i++) {
            ServerSocket socket = new ServerSocket();
            try {
                socket.setReuseAddress(true);
                socket.bind(new InetSocketAddress(TCP_PORT + i));
                server = socket;
                final ServerSocket bound = socket;
                acceptThread = new Thread(() -> acceptLoop(bound), "ribbon-accept");
                acceptThread.start();
                return TCP_PORT + i;
            } catch (IOException e) {
                last = e;
                closeQuiet(socket);
            }
        }
        throw last;
    }

    private void acceptLoop(ServerSocket socket) {
        while (hosting && !socket.isClosed()) {
            try {
                Socket client = socket.accept();
                if (peers.size() >= 5) {
                    try {
                        write(client.getOutputStream(), "{\"k\":\"full\"}");
                    } catch (Exception ignored) {
                    }
                    closeQuiet(client);
                    continue;
                }
                client.setTcpNoDelay(true);
                client.setKeepAlive(true);
                String peerId = "p" + peerSeq.getAndIncrement();
                Peer peer = new Peer(peerId, client, client.getOutputStream());
                peers.put(peerId, peer);
                new Thread(() -> readLoop(peerId, client), "ribbon-" + peerId).start();
            } catch (Exception e) {
                if (hosting) Log.w(TAG, "accept", e);
                break;
            }
        }
    }

    private void readLoop(String peerId, Socket socket) {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        try (InputStream in = socket.getInputStream()) {
            int n;
            while ((n = in.read(buf)) >= 0) {
                for (int i = 0; i < n; i++) {
                    if (buf[i] == '\n') {
                        if (line.size() > 0) {
                            String text = new String(line.toByteArray(), StandardCharsets.UTF_8);
                            JSObject data = new JSObject();
                            data.put("peerId", peerId);
                            data.put("text", text);
                            emit("message", data);
                        }
                        line.reset();
                    } else if (line.size() < 800000) {
                        line.write(buf[i]);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        peers.remove(peerId);
        closeQuiet(socket);
        JSObject gone = new JSObject();
        gone.put("peerId", peerId);
        emit("peerGone", gone);
    }

    private void startBeacon() throws Exception {
        DatagramSocket sock = new DatagramSocket();
        sock.setBroadcast(true);
        Network wifi = wifiNetwork();
        if (wifi != null) {
            try {
                wifi.bindSocket(sock);
            } catch (Exception ignored) {
            }
        }
        beaconSock = sock;
        beaconThread = new Thread(() -> {
            while (hosting) {
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("g", "ribbon");
                    obj.put("v", 1);
                    obj.put("id", hostId);
                    obj.put("name", hostName);
                    obj.put("port", listenPort);
                    obj.put("players", peers.size() + 1);
                    obj.put("color", hostColor);
                    byte[] payload = obj.toString().getBytes(StandardCharsets.UTF_8);
                    sendBeacon(sock, payload);
                } catch (Exception e) {
                    Log.w(TAG, "beacon", e);
                }
                try {
                    Thread.sleep(800);
                } catch (InterruptedException e) {
                    return;
                }
            }
        }, "ribbon-beacon");
        beaconThread.start();
    }

    private void sendBeacon(DatagramSocket sock, byte[] payload) {
        ArrayDeque<InetAddress> targets = new ArrayDeque<>();
        try {
            targets.add(InetAddress.getByName("255.255.255.255"));
        } catch (Exception ignored) {
        }
        try {
            Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
            while (ifs != null && ifs.hasMoreElements()) {
                NetworkInterface nif = ifs.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (java.net.InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    InetAddress broadcast = ia.getBroadcast();
                    if (broadcast != null) targets.add(broadcast);
                }
            }
        } catch (Exception ignored) {
        }
        for (InetAddress target : targets) {
            try {
                sock.send(new DatagramPacket(payload, payload.length, target, UDP_PORT));
            } catch (Exception ignored) {
            }
        }
    }

    private void startListen() throws Exception {
        DatagramSocket sock = new DatagramSocket(null);
        sock.setReuseAddress(true);
        sock.setBroadcast(true);
        sock.bind(new InetSocketAddress(UDP_PORT));
        Network wifi = wifiNetwork();
        if (wifi != null) {
            try {
                wifi.bindSocket(sock);
            } catch (Exception ignored) {
            }
        }
        listenSock = sock;
        listenThread = new Thread(() -> {
            byte[] buf = new byte[1024];
            while (browsing && !sock.isClosed()) {
                try {
                    DatagramPacket packet = new DatagramPacket(buf, buf.length);
                    sock.receive(packet);
                    String raw = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8);
                    JSONObject obj = new JSONObject(raw);
                    if (!"ribbon".equals(obj.optString("g"))) continue;
                    String id = obj.optString("id", "");
                    if (id.isEmpty() || id.equals(hostId) || !id.matches("[A-Za-z0-9]{1,16}")) continue;
                    int port = obj.optInt("port", 0);
                    if (port < TCP_PORT || port > TCP_PORT + 7) continue;
                    String name = obj.optString("name", "Rider").replaceAll("[\\p{Cntrl}]", " ").trim();
                    if (name.isEmpty()) name = "Rider";
                    if (name.length() > 14) name = name.substring(0, 14);
                    int players = obj.optInt("players", 1);
                    int color = obj.optInt("color", 0);
                    if (players < 1) players = 1;
                    if (color < 0 || color > 5) color = 0;
                    InetAddress addr = packet.getAddress();
                    if (!(addr instanceof Inet4Address)) continue;
                    emitServer(id, name, addr.getHostAddress(), port, players, color);
                } catch (Exception e) {
                    if (!browsing || sock.isClosed()) break;
                    try {
                        Thread.sleep(200);
                    } catch (InterruptedException ie) {
                        return;
                    }
                }
            }
        }, "ribbon-listen");
        listenThread.start();
    }

    private void emitServer(String id, String name, String host, int port, int players, int color) {
        if (host == null || host.isEmpty() || port < TCP_PORT || port > TCP_PORT + 7) return;
        if (players < 1) players = 1;
        if (color < 0 || color > 5) color = 0;
        JSObject data = new JSObject();
        data.put("id", id);
        data.put("name", name);
        data.put("host", host);
        data.put("port", port);
        data.put("players", players);
        data.put("color", color);
        emit("server", data);
    }

    private void emit(String event, JSObject data) {
        try {
            notifyListeners(event, data);
        } catch (Exception ignored) {
        }
    }

    private Network wifiNetwork() {
        try {
            Context ctx = getContext();
            if (ctx == null) return null;
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            for (Network net : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return net;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private void acquireMulticast() {
        if (multicastLock != null && multicastLock.isHeld()) return;
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            WifiManager wifi = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi == null) return;
            multicastLock = wifi.createMulticastLock("ribbon");
            multicastLock.setReferenceCounted(false);
            multicastLock.acquire();
        } catch (Exception e) {
            Log.w(TAG, "multicast", e);
        }
    }

    private void releaseMulticast() {
        try {
            if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        } catch (Exception ignored) {
        }
        multicastLock = null;
    }

    private NsdManager nsd() {
        if (nsd != null) return nsd;
        Context ctx = getContext();
        if (ctx == null) return null;
        nsd = (NsdManager) ctx.getSystemService(Context.NSD_SERVICE);
        return nsd;
    }

    private void registerNsd() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post(this::registerNsd);
            return;
        }
        NsdManager manager = nsd();
        if (manager == null) return;
        NsdServiceInfo info = new NsdServiceInfo();
        String label = hostId.replaceAll("[^A-Za-z0-9]", "");
        if (label.isEmpty()) label = "Rider";
        if (label.length() > 12) label = label.substring(0, 12);
        info.setServiceName("R" + label);
        info.setServiceType(SERVICE_TYPE);
        info.setPort(listenPort);
        info.setAttribute("id", hostId);
        info.setAttribute("nm", hostName);
        info.setAttribute("c", Integer.toString(hostColor));
        regListener = new NsdManager.RegistrationListener() {
            @Override public void onRegistrationFailed(NsdServiceInfo s, int err) { Log.w(TAG, "nsd reg " + err); }
            @Override public void onUnregistrationFailed(NsdServiceInfo s, int err) {}
            @Override public void onServiceRegistered(NsdServiceInfo s) { Log.i(TAG, "nsd up " + s.getServiceName()); }
            @Override public void onServiceUnregistered(NsdServiceInfo s) {}
        };
        try {
            manager.registerService(info, NsdManager.PROTOCOL_DNS_SD, regListener);
        } catch (Exception e) {
            Log.w(TAG, "nsd register", e);
        }
    }

    private void discoverNsd() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post(this::discoverNsd);
            return;
        }
        NsdManager manager = nsd();
        if (manager == null) return;
        discListener = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String type, int err) { Log.w(TAG, "nsd start " + err); }
            @Override public void onStopDiscoveryFailed(String type, int err) {}
            @Override public void onDiscoveryStarted(String type) {}
            @Override public void onDiscoveryStopped(String type) {}
            @Override public void onServiceFound(NsdServiceInfo service) {
                if (!browsing || service == null) return;
                String type = service.getServiceType();
                if (type == null || !type.contains("_ribbon._tcp")) return;
                synchronized (resolveQueue) {
                    resolveQueue.add(service);
                }
                pumpResolve();
            }
            @Override public void onServiceLost(NsdServiceInfo service) {}
        };
        try {
            manager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discListener);
        } catch (Exception e) {
            Log.w(TAG, "nsd discover", e);
        }
    }

    private void pumpResolve() {
        final NsdManager manager = nsd;
        if (manager == null) return;
        final NsdServiceInfo next;
        synchronized (resolveQueue) {
            if (resolving) return;
            next = resolveQueue.poll();
            if (next == null) return;
            resolving = true;
        }
        try {
            manager.resolveService(next, new NsdManager.ResolveListener() {
                @Override public void onResolveFailed(NsdServiceInfo s, int err) { finishResolve(); }
                @Override public void onServiceResolved(NsdServiceInfo resolved) {
                    try {
                        Map<String, byte[]> attrs = resolved.getAttributes();
                        byte[] idRaw = attrs == null ? null : attrs.get("id");
                        byte[] nameRaw = attrs == null ? null : attrs.get("nm");
                        byte[] colorRaw = attrs == null ? null : attrs.get("c");
                        String id = idRaw == null ? "" : new String(idRaw, StandardCharsets.UTF_8);
                        String name = nameRaw == null ? "Rider" : new String(nameRaw, StandardCharsets.UTF_8);
                        int color = 0;
                        if (colorRaw != null) {
                            try {
                                color = Integer.parseInt(new String(colorRaw, StandardCharsets.UTF_8).trim());
                            } catch (Exception ignored) {
                            }
                        }
                        InetAddress addr = resolved.getHost();
                        if (!id.isEmpty() && !id.equals(hostId) && id.matches("[A-Za-z0-9]{1,16}") && addr instanceof Inet4Address) {
                            emitServer(id, name, addr.getHostAddress(), resolved.getPort(), 1, color);
                        }
                    } catch (Exception ignored) {
                    }
                    finishResolve();
                }
            });
        } catch (Exception e) {
            finishResolve();
        }
    }

    private void finishResolve() {
        synchronized (resolveQueue) {
            resolving = false;
        }
        pumpResolve();
    }

    private void stopHostInternal() {
        hosting = false;
        if (acceptThread != null) acceptThread.interrupt();
        if (beaconThread != null) beaconThread.interrupt();
        closeQuiet(server);
        server = null;
        closeQuiet(beaconSock);
        beaconSock = null;
        for (Peer peer : peers.values()) closeQuiet(peer.socket);
        peers.clear();
        NsdManager manager = nsd;
        if (manager != null && regListener != null) {
            try { manager.unregisterService(regListener); } catch (Exception ignored) {}
        }
        regListener = null;
        if (!browsing) releaseMulticast();
    }

    private void stopBrowseInternal() {
        browsing = false;
        if (listenThread != null) listenThread.interrupt();
        closeQuiet(listenSock);
        listenSock = null;
        NsdManager manager = nsd;
        if (manager != null && discListener != null) {
            try { manager.stopServiceDiscovery(discListener); } catch (Exception ignored) {}
        }
        discListener = null;
        synchronized (resolveQueue) {
            resolveQueue.clear();
            resolving = false;
        }
        if (!hosting) releaseMulticast();
    }

    private void closeGuest() {
        Socket socket = guestSock;
        guestSock = null;
        closeQuiet(socket);
    }

    private static void write(OutputStream out, String text) throws Exception {
        synchronized (out) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.write('\n');
            out.flush();
        }
    }

    private static void closeQuiet(ServerSocket socket) {
        if (socket == null) return;
        try { socket.close(); } catch (Exception ignored) {}
    }

    private static void closeQuiet(DatagramSocket socket) {
        if (socket == null) return;
        try { socket.close(); } catch (Exception ignored) {}
    }

    private static void closeQuiet(Socket socket) {
        if (socket == null) return;
        try { socket.close(); } catch (Exception ignored) {}
    }

    private static final class Peer {
        final String peerId;
        final Socket socket;
        final OutputStream out;
        Peer(String peerId, Socket socket, OutputStream out) {
            this.peerId = peerId;
            this.socket = socket;
            this.out = out;
        }
    }
}
