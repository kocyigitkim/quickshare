import React from 'react'
import { StatusBar } from 'react-native'
import { NavigationContainer, DarkTheme } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import type { RootStackParamList } from './src/navigation/types'
import { colors } from './src/theme'
import SplashScreen from './src/screens/SplashScreen'
import MainScreen from './src/screens/MainScreen'
import PairingConfirmScreen from './src/screens/PairingConfirmScreen'
import TransferScreen from './src/screens/TransferScreen'
import SummaryScreen from './src/screens/SummaryScreen'
import QrScreen from './src/screens/QrScreen'

const Stack = createNativeStackNavigator<RootStackParamList>()

const navTheme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bgMain, card: colors.bgMain, border: 'transparent' },
}

export default function App() {
  return (
    <NavigationContainer theme={navTheme}>
      <StatusBar barStyle="light-content" />
      <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bgMain }, animation: 'slide_from_right' }}>
        <Stack.Screen name="Splash" component={SplashScreen} />
        <Stack.Screen name="Main" component={MainScreen} />
        <Stack.Screen name="PairingConfirm" component={PairingConfirmScreen} />
        <Stack.Screen name="Transfer" component={TransferScreen} />
        <Stack.Screen name="Summary" component={SummaryScreen} />
        <Stack.Screen name="Qr" component={QrScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}
