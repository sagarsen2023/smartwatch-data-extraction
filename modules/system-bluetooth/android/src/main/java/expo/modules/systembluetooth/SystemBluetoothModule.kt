package expo.modules.systembluetooth

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class MissingBluetoothPermissionException :
  CodedException("ERR_BLUETOOTH_PERMISSION", "BLUETOOTH_CONNECT permission is not granted", null)

class BluetoothUnavailableException :
  CodedException("ERR_BLUETOOTH_UNAVAILABLE", "Bluetooth is not available or is turned off", null)

/**
 * Exposes the phone's system-level Bluetooth view, which react-native-ble-plx cannot see:
 * paired (bonded) devices and devices connected by *any* app or by the OS (GATT, audio, hearing aid...).
 */
class SystemBluetoothModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("SystemBluetooth")

    Function("isAvailable") {
      val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
      adapter != null && hasConnectPermission() && adapter.isEnabled
    }

    // Runs on a background thread, so waiting for profile proxies below does not block the UI.
    AsyncFunction("getDevicesAsync") {
      collectDevices()
    }
  }

  private fun hasConnectPermission(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

  @SuppressLint("MissingPermission")
  private fun collectDevices(): List<Map<String, Any?>> {
    if (!hasConnectPermission()) throw MissingBluetoothPermissionException()
    val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
      ?: throw BluetoothUnavailableException()
    val adapter = manager.adapter
    if (adapter == null || !adapter.isEnabled) throw BluetoothUnavailableException()

    val devices = linkedMapOf<String, BluetoothDevice>()
    val profiles = mutableMapOf<String, MutableSet<String>>()
    fun add(device: BluetoothDevice, profile: String?) {
      devices.putIfAbsent(device.address, device)
      if (profile != null) profiles.getOrPut(device.address) { mutableSetOf() }.add(profile)
    }

    adapter.bondedDevices.orEmpty().forEach { add(it, null) }

    // GATT connections held by any app on the phone (e.g. a watch's companion app).
    manager.getConnectedDevices(BluetoothProfile.GATT).forEach { add(it, "GATT") }

    val proxyProfiles = buildMap {
      put(BluetoothProfile.HEADSET, "HEADSET")
      put(BluetoothProfile.A2DP, "A2DP")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) put(BluetoothProfile.HEARING_AID, "HEARING_AID")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) put(BluetoothProfile.LE_AUDIO, "LE_AUDIO")
    }
    for ((profile, label) in proxyProfiles) {
      connectedViaProfile(profile).forEach { add(it, label) }
    }

    return devices.values.map { device ->
      val profileList = profiles[device.address].orEmpty().sorted()
      val aclConnected = isAclConnected(device)
      mapOf(
        "address" to device.address,
        "name" to device.name,
        "alias" to (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) device.alias else null),
        "type" to deviceType(device.type),
        "bonded" to (device.bondState == BluetoothDevice.BOND_BONDED),
        "connected" to (aclConnected ?: profileList.isNotEmpty()),
        "profiles" to profileList,
        "majorClass" to majorClass(device.bluetoothClass),
      )
    }
  }

  /** Profile connection lists are only available through an asynchronously delivered proxy. */
  @SuppressLint("MissingPermission")
  private fun connectedViaProfile(profile: Int): List<BluetoothDevice> {
    val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter
    val latch = CountDownLatch(1)
    var result: List<BluetoothDevice> = emptyList()
    val listener = object : BluetoothProfile.ServiceListener {
      override fun onServiceConnected(p: Int, proxy: BluetoothProfile) {
        result = try {
          proxy.connectedDevices
        } catch (e: SecurityException) {
          emptyList()
        }
        adapter.closeProfileProxy(p, proxy)
        latch.countDown()
      }

      override fun onServiceDisconnected(p: Int) {
        latch.countDown()
      }
    }
    if (!adapter.getProfileProxy(context, listener, profile)) return emptyList()
    latch.await(2, TimeUnit.SECONDS)
    return result
  }

  /** BluetoothDevice.isConnected() is hidden API; returns null if the platform blocks it. */
  private fun isAclConnected(device: BluetoothDevice): Boolean? =
    try {
      device.javaClass.getMethod("isConnected").invoke(device) as? Boolean
    } catch (e: Throwable) {
      null
    }

  private fun deviceType(type: Int) =
    when (type) {
      BluetoothDevice.DEVICE_TYPE_CLASSIC -> "classic"
      BluetoothDevice.DEVICE_TYPE_LE -> "le"
      BluetoothDevice.DEVICE_TYPE_DUAL -> "dual"
      else -> "unknown"
    }

  private fun majorClass(cls: BluetoothClass?) =
    when (cls?.majorDeviceClass) {
      null -> null
      BluetoothClass.Device.Major.AUDIO_VIDEO -> "audio"
      BluetoothClass.Device.Major.WEARABLE -> "wearable"
      BluetoothClass.Device.Major.PHONE -> "phone"
      BluetoothClass.Device.Major.COMPUTER -> "computer"
      BluetoothClass.Device.Major.HEALTH -> "health"
      BluetoothClass.Device.Major.PERIPHERAL -> "peripheral"
      BluetoothClass.Device.Major.IMAGING -> "imaging"
      BluetoothClass.Device.Major.TOY -> "toy"
      BluetoothClass.Device.Major.NETWORKING -> "networking"
      else -> "uncategorized"
    }
}
