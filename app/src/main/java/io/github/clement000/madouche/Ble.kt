package io.github.clement000.madouche

import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.Manifest.permission.BLUETOOTH_CONNECT
import android.Manifest.permission.BLUETOOTH_SCAN
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.util.UUID

/**
 * Liaison avec le pommeau : une seule demande à la fois, tout sur le fil principal.
 * Les erreurs sont des codes, traduits en phrases par app.js.
 */
@SuppressLint("MissingPermission") // vérifiées dans connect()
@Suppress("DEPRECATION") // les anciennes signatures GATT marchent sur toutes les versions
class Ble(private val activity: Activity, private val reply: (id: Int, error: String?, value: String?) -> Unit) {
    companion object {
        const val REQUEST_PERMISSION = 1
        const val REQUEST_ENABLE = 2
        private const val SCAN_MS = 20_000L
        private const val CONNECT_MS = 15_000L
        private const val OPERATION_MS = 5_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private val adapter: BluetoothAdapter? = activity.getSystemService(BluetoothManager::class.java)?.adapter
    private val permissions =
        if (Build.VERSION.SDK_INT >= 31) arrayOf(BLUETOOTH_SCAN, BLUETOOTH_CONNECT) else arrayOf(ACCESS_FINE_LOCATION)
    private var pending: Int? = null
    private var gatt: BluetoothGatt? = null
    private var scan: ScanCallback? = null
    private val timeout = Runnable { finish(if (scan != null) "timeout" else "lost") }

    private fun begin(id: Int, delay: Long?) {
        finish("cancelled")
        pending = id
        if (delay != null) main.postDelayed(timeout, delay)
    }

    private fun finish(error: String?, value: String? = null) {
        main.removeCallbacks(timeout)
        stopScan()
        val id = pending ?: return
        pending = null
        reply(id, error, value)
    }

    fun connect(id: Int) {
        begin(id, null)
        close()
        when {
            adapter == null -> finish("unsupported")
            permissions.any { activity.checkSelfPermission(it) != PERMISSION_GRANTED } ->
                activity.requestPermissions(permissions, REQUEST_PERMISSION)
            else -> checkRadio()
        }
    }

    fun onPermission(results: IntArray) {
        if (pending == null) return
        if (results.isNotEmpty() && results.all { it == PERMISSION_GRANTED }) checkRadio() else finish("permission")
    }

    private fun checkRadio() {
        if (adapter?.isEnabled == true) startScan()
        else activity.startActivityForResult(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), REQUEST_ENABLE)
    }

    fun onEnabled(ok: Boolean) {
        if (pending == null) return
        if (ok) startScan() else finish("bluetooth")
    }

    private fun startScan() {
        if (Build.VERSION.SDK_INT in 28..30 && !activity.getSystemService(LocationManager::class.java).isLocationEnabled) {
            return finish("location")
        }
        val scanner = adapter?.bluetoothLeScanner ?: return finish("bluetooth")
        val callback = object : ScanCallback() {
            override fun onScanResult(type: Int, result: ScanResult) {
                val name = result.scanRecord?.deviceName ?: result.device.name ?: return
                if (scan === this && name.startsWith("HYDRA", ignoreCase = true)) open(result.device)
            }
            override fun onScanFailed(code: Int) { if (scan === this) finish("timeout") }
        }
        scan = callback
        main.postDelayed(timeout, SCAN_MS)
        scanner.startScan(null, ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), callback)
    }

    private fun stopScan() {
        val callback = scan ?: return
        scan = null
        // Lève une exception si le Bluetooth vient d'être coupé.
        runCatching { adapter?.bluetoothLeScanner?.stopScan(callback) }
    }

    private fun open(device: BluetoothDevice) {
        stopScan()
        main.removeCallbacks(timeout)
        main.postDelayed(timeout, CONNECT_MS)
        gatt = device.connectGatt(activity, false, Callback(), BluetoothDevice.TRANSPORT_LE)
    }

    private inner class Callback : BluetoothGattCallback() {
        /** Ignore les réponses tardives d'une liaison déjà remplacée. */
        private fun on(g: BluetoothGatt, block: () -> Unit) { main.post { if (g === gatt) block() } }

        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, state: Int) = on(g) {
            if (status == BluetoothGatt.GATT_SUCCESS && state == BluetoothProfile.STATE_CONNECTED) {
                if (!g.discoverServices()) { close(); finish("lost") }
            } else if (state == BluetoothProfile.STATE_DISCONNECTED) { close(); finish("lost") }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) = on(g) {
            if (status == BluetoothGatt.GATT_SUCCESS) finish(null, g.device.address) else { close(); finish("lost") }
        }

        @Deprecated("Deprecated in Java")
        override fun onCharacteristicRead(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) {
            val value = c.value?.joinToString("") { "%02x".format(it) }
            on(g) { if (status == BluetoothGatt.GATT_SUCCESS && value != null) finish(null, value) else finish("gatt-$status") }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) =
            on(g) { if (status == BluetoothGatt.GATT_SUCCESS) finish(null) else finish("gatt-$status") }
    }

    private fun find(short: String): BluetoothGattCharacteristic? {
        val uuid = UUID.fromString("0000$short-0000-1000-8000-00805f9b34fb")
        return gatt?.services?.firstNotNullOfOrNull { it.getCharacteristic(uuid) }
    }

    fun read(id: Int, short: String) {
        begin(id, OPERATION_MS)
        val g = gatt ?: return finish("lost")
        val c = find(short) ?: return finish("missing")
        if (!g.readCharacteristic(c)) finish("lost")
    }

    fun write(id: Int, short: String, hex: String) {
        begin(id, OPERATION_MS)
        val g = gatt ?: return finish("lost")
        val c = find(short) ?: return finish("missing")
        c.value = hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        if (!g.writeCharacteristic(c)) finish("lost")
    }

    fun disconnect(id: Int) {
        finish("cancelled")
        close()
        reply(id, null, null)
    }

    fun close() {
        val g = gatt ?: return
        gatt = null
        g.disconnect()
        g.close()
    }
}
